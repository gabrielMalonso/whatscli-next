import { chmodSync, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { installConsoleDiagnostics, writeDiagnostic } from './diagnostics.js';
import { dispatchRequest } from './dispatch.js';
import { writeMedia } from './media.js';
import { MediaUpload } from './media-upload.js';
import type { MediaStream } from './media.js';
import type { CallAudio } from './call-sound.js';
import { dataDirectory, socketPath } from './paths.js';
import { isMissing } from './private-paths.js';
import { createRuntime } from './runtime.js';
import { liveWaVersion } from './wa-version.js';
import { FRAME_CENSUS_ENV } from './frame-census.js';
import { CommandError, errorResponse, errorSummary } from './errors.js';
import { obsCode } from './observability.js';
import type { ObsFields } from './observability.js';
import { timing } from './observability-context.js';

/** A client that neither reads nor writes for this long is disconnected. */
const IDLE_CLIENT_MS = 150_000;
/** How long a failed shutdown may take to end by itself before the process exits. */
const FAILED_SHUTDOWN_EXIT_MS = 5000;
/** The same for a complete one: a media server being dialed holds the event loop, and nothing stops it. */
const SHUTDOWN_EXIT_MS = 500;

process.umask(0o077);

// Loading this module means running a daemon: route dependency console output to stderr.
installConsoleDiagnostics();
// A missing exit line after the last entry means the process was killed (for example SIGKILL).
process.once('exit', (code) => {
  writeDiagnostic({
    level: 'lifecycle',
    event: 'exit',
    pid: process.pid,
    code,
  });
});

type DaemonOptions = {
  dataDir: string;
  offline: boolean;
  allowJid?: string | undefined;
};

/** Why an orderly shutdown ran after the daemon became ready. */
type StopReason = 'stop-command' | 'SIGINT' | 'SIGTERM';

/**
 * Run the daemon in this process. Resolves once it is ready (after the `ready` lifecycle line);
 * `stopped` settles after an orderly shutdown, or rejects if cleanup failed.
 * Startup failures reject; classify them with runtimeExitCode.
 */
export async function runDaemon(
  options: DaemonOptions,
): Promise<{ stopped: Promise<StopReason> }> {
  if (!['linux', 'darwin'].includes(process.platform))
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Only Linux and macOS are supported',
    );
  const directory = options.dataDir;
  const path = socketPath(directory);
  // The lifetime writer lock is acquired before any connection or stale socket cleanup.
  const runtime = createRuntime({
    dataDir: directory,
    connect: !options.offline,
    ...(options.allowJid === undefined ? {} : { allowedJid: options.allowJid }),
    lifecycle: writeDiagnostic,
    keepMedia: true,
    // Offline never reaches WhatsApp, including its version lookup.
    ...(options.offline ? {} : { resolveVersion: liveWaVersion }),
    ...(process.env[FRAME_CENSUS_ENV] === '1'
      ? { frameCensus: writeDiagnostic }
      : {}),
  });
  // The writer lock is held: record which process and build own this data directory.
  writeDiagnostic({
    level: 'lifecycle',
    event: 'startup',
    pid: process.pid,
    build: runtime.build,
    network: !options.offline,
  });
  const restoreConsole = installConsoleDiagnostics(() =>
    runtime.observability.record('diagnostic', { label: 'dependency' }),
  );
  const clients = new Set<Socket>();
  const active = new Set<Promise<void>>();
  const signalHandlers: Array<['SIGINT' | 'SIGTERM', () => void]> = [];
  let stopping: Promise<void> | undefined;
  let settleStopped!: (reason: StopReason, done: Promise<void>) => void;
  const stopped = new Promise<StopReason>((resolve, reject) => {
    settleStopped = (reason, done) => {
      void done.then(() => resolve(reason), reject);
    };
  });
  // Callers observe cleanup failure; it is also logged as shutdown-failed.
  stopped.catch(() => {});
  let socketInode: number | undefined;
  const server = createServer((client) => {
    clients.add(client);
    client.setTimeout(IDLE_CLIENT_MS, () => client.destroy());
    client.on('error', () => {});
    const left = new AbortController();
    client.once('close', () => {
      clients.delete(client);
      left.abort(new CommandError('UNKNOWN', 'The client left'));
    });
    let buffer: Buffer = Buffer.alloc(0);
    const started = performance.now();
    const respond = (
      value: Record<string, unknown>,
      meta: { parsed: boolean; capture: boolean; fields: ObsFields },
    ): void => {
      const line = JSON.stringify(value) + '\n';
      const responseBytes = client.destroyed ? 0 : Buffer.byteLength(line);
      // A file nobody asked for is not read, and must not hide that the client left.
      client.resume();
      // An upload turned it off.
      client.setTimeout(IDLE_CLIENT_MS);
      if (!client.destroyed) client.end(line);
      record(meta, responseBytes, value);
    };
    const record = (
      meta: { parsed: boolean; capture: boolean; fields: ObsFields },
      responseBytes: number,
      value: { ok?: unknown; code?: unknown },
    ): void => {
      if (meta.capture)
        runtime.observability.record(
          meta.parsed ? 'transport' : 'parser',
          {
            ...meta.fields,
            ...timing(started, meta.fields.waitedMs),
            requestBytes: client.bytesRead,
            responseBytes,
            ok: value.ok === true,
            code: value.ok === true ? 'OK' : obsCode(value.code),
          },
          'daemon',
        );
    };
    const respondStream = async (
      outcome: Awaited<ReturnType<typeof dispatchRequest>>,
      media: MediaStream,
    ): Promise<void> => {
      const before = client.bytesWritten;
      let error: unknown;
      try {
        const write = async (data: Buffer | string) => {
          media.signal.throwIfAborted();
          if (!client.write(data))
            await once(client, 'drain', { signal: media.signal });
        };
        await write(JSON.stringify(outcome.response) + '\n');
        error = await writeMedia(
          media,
          String(outcome.response.id),
          // The last lines go out also after the transfer itself ended.
          (data) => (media.signal.aborted ? last(data) : write(data)),
        );
      } catch (cause) {
        error = cause;
      } finally {
        media.close();
        client.end();
      }
      record(
        outcome,
        client.bytesWritten - before,
        error === undefined ? { ok: true } : errorResponse(error),
      );
    };
    const respondAudio = (
      outcome: Awaited<ReturnType<typeof dispatchRequest>>,
      audio: CallAudio,
      early: Buffer,
    ): Promise<void> => {
      const line = JSON.stringify(outcome.response) + '\n';
      client.write(line);
      // Like any other request: nothing is recorded of the sound.
      record(outcome, Buffer.byteLength(line), { ok: true });
      return audio.open(client, early);
    };
    const last = async (data: Buffer | string) => {
      if (!client.destroyed) client.write(data);
    };
    client.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\n');
      if ((end < 0 ? buffer.length : end) > 131072) {
        client.removeAllListeners('data');
        respond(
          {
            id: null,
            ...errorResponse(
              new CommandError('INVALID_ARGUMENT', 'Request exceeds 128 KiB'),
            ),
          },
          { parsed: false, capture: true, fields: { action: 'unknown' } },
        );
        return;
      }
      if (end < 0) return;
      client.removeAllListeners('data');
      const line = buffer.toString('utf8', 0, end);
      const early = buffer.subarray(end + 1);
      const work = (async () => {
        const outcome = await dispatchRequest(runtime, line, {
          extraEnvelope: { running: true, pid: process.pid },
          beforeExecute: (command) => {
            if (stopping && command.command !== 'status')
              throw new CommandError(
                'PRECONDITION_FAILED',
                'Daemon is stopping',
                {
                  details: { reason: 'runtime-stopping' },
                },
              );
            // Its sound can come right behind it, and must wait for who takes it.
            if (command.command === 'call-audio') client.pause();
          },
          streamUntil: left.signal,
          transfer: (id, file) => new MediaUpload(client, id, file, early),
        });
        if (outcome.stream) await respondStream(outcome, outcome.stream);
        else if (outcome.audio)
          await respondAudio(outcome, outcome.audio, early);
        else respond(outcome.response, outcome);
        if (outcome.command?.command === 'stop' && outcome.response.ok === true)
          void shutdown('stop-command');
      })();
      active.add(work);
      void work.finally(() => active.delete(work));
    });
  });
  function shutdown(
    reason: 'stop-command' | 'SIGINT' | 'SIGTERM' | 'startup-failed',
  ): Promise<void> {
    if (stopping) return stopping;
    writeDiagnostic({ level: 'lifecycle', event: 'shutdown-started', reason });
    stopping = (async () => {
      try {
        // Cancel network waits first; their uncertain results are persisted before closing SQLite.
        await runtime.stop();
        await Promise.allSettled([...active]);
        await runtime.close();
        // Keep status reachable until SDK cleanup and the writer lock are both released.
        if (server.listening) server.close();
        for (const client of clients) client.destroy();
        try {
          const stat = lstatSync(path);
          if (
            stat.isSocket() &&
            stat.ino === socketInode &&
            stat.uid === process.getuid?.()
          )
            unlinkSync(path);
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
        writeDiagnostic({
          level: 'lifecycle',
          event: 'shutdown-complete',
          reason,
        });
        setTimeout(() => process.exit(), SHUTDOWN_EXIT_MS).unref();
      } catch (error) {
        // A failed cleanup must still end the process: nothing serves requests
        // any more, and only its exit frees the writer lock.
        await Promise.allSettled([...active]);
        if (server.listening) server.close();
        for (const client of clients) client.destroy();
        throw error;
      } finally {
        for (const [signal, handler] of signalHandlers)
          process.off(signal, handler);
        signalHandlers.length = 0;
        restoreConsole();
      }
    })();
    if (reason !== 'startup-failed') settleStopped(reason, stopping);
    stopping.catch((error: unknown) => {
      writeDiagnostic({
        ...errorSummary(error),
        level: 'lifecycle',
        event: 'shutdown-failed',
      });
      process.exitCode = 1;
      // An SDK socket that failed to end can hold the event loop open.
      setTimeout(() => process.exit(), FAILED_SHUTDOWN_EXIT_MS).unref();
    });
    return stopping;
  }
  try {
    try {
      const stale = lstatSync(path);
      if (
        !stale.isSocket() ||
        stale.uid !== process.getuid?.() ||
        stale.mode & 0o077
      )
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Existing control path is not an owned private socket; preserving it',
        );
      await new Promise<void>((resolve, reject) => {
        const probe = connect(path);
        probe.setTimeout(500, () => {
          probe.destroy();
          reject(
            new CommandError(
              'PRECONDITION_FAILED',
              'Existing socket did not respond; preserving it',
            ),
          );
        });
        probe.once('connect', () => {
          probe.destroy();
          reject(
            new CommandError(
              'PRECONDITION_FAILED',
              'Existing socket is active; preserving it',
              { details: { reason: 'data-directory-in-use' } },
            ),
          );
        });
        probe.once('error', (error) => {
          probe.destroy();
          if ('code' in error && error.code === 'ECONNREFUSED') resolve();
          else reject(error);
        });
      });
      if (lstatSync(path).ino !== stale.ino)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Control socket changed; preserving it',
        );
      unlinkSync(path);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    chmodSync(path, 0o600);
    socketInode = lstatSync(path).ino;
    // Keep listening after the first signal: a repeated Ctrl-C or SIGTERM must not
    // take Node's default action and abort SDK cleanup and database closure.
    let signalled = false;
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const handler = () => {
        if (signalled) {
          writeDiagnostic({
            level: 'lifecycle',
            event: 'signal',
            signal,
            ignored: true,
          });
          return;
        }
        signalled = true;
        writeDiagnostic({ level: 'lifecycle', event: 'signal', signal });
        void shutdown(signal);
      };
      signalHandlers.push([signal, handler]);
      process.on(signal, handler);
    }
    runtime.start();
    writeDiagnostic({ level: 'lifecycle', event: 'ready', pid: process.pid });
  } catch (error) {
    await shutdown('startup-failed');
    throw error;
  }
  return { stopped };
}

/** The internal entry used by the background `start`: same lifecycle, stderr to daemon.log. */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      offline: { type: 'boolean', default: false },
      'allow-jid': { type: 'string' },
    },
  });
  // Cleanup failure is logged as shutdown-failed and exits with code 1.
  await runDaemon({
    dataDir: dataDirectory({ path: values['data-dir'] }),
    offline: values.offline,
    allowJid: values['allow-jid'],
  });
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  (() => {
    try {
      return pathToFileURL(realpathSync(entry)).href === import.meta.url;
    } catch {
      return false;
    }
  })()
)
  main().catch((error: unknown) => {
    writeDiagnostic(errorSummary(error));
    process.exitCode = 1;
  });
