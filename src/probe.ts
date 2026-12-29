import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { installConsoleDiagnostics } from './diagnostics.js';
import { dispatchRequest } from './dispatch.js';
import { createRuntime } from './runtime.js';
import { liveWaVersion } from './wa-version.js';
import { encode } from './store.js';
import { errorResponse } from './errors.js';
import { obsCode } from './observability.js';

process.umask(0o077);
installConsoleDiagnostics();

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: '.private/probe' },
      connect: { type: 'boolean', default: false },
      'test-jid': { type: 'string' },
    },
  });
  const runtime = createRuntime({
    dataDir: values['data-dir'],
    connect: values.connect,
    requireAllowedJid: true,
    ...(values.connect ? { resolveVersion: liveWaVersion } : {}),
    ...(values['test-jid'] === undefined
      ? {}
      : { allowedJid: values['test-jid'] }),
  });
  const restoreConsole = installConsoleDiagnostics(() =>
    runtime.observability.record('diagnostic', { label: 'dependency' }),
  );
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const stopInput = (): void => {
    // A failed stop rejects again in runtime.close(), which main() reports safely.
    const closeInput = (): void => input.close();
    void runtime.stop().then(closeInput, closeInput);
  };
  process.once('SIGINT', stopInput);
  process.once('SIGTERM', stopInput);
  try {
    runtime.start();
    for await (const line of input) {
      const started = performance.now();
      const outcome = await dispatchRequest(runtime, line);
      const output = encode(outcome.response) + '\n';
      process.stdout.write(output);
      if (outcome.capture)
        runtime.observability.record(
          outcome.parsed ? 'transport' : 'parser',
          {
            ...outcome.fields,
            durationMs: performance.now() - started,
            requestBytes: Buffer.byteLength(line),
            stdoutBytes: Buffer.byteLength(output),
            ok: outcome.response.ok === true,
            code:
              outcome.response.ok === true
                ? 'OK'
                : obsCode(outcome.response.code),
          },
          'probe',
        );
      if (outcome.command?.command === 'stop' && outcome.response.ok === true)
        break;
    }
  } finally {
    process.off('SIGINT', stopInput);
    process.off('SIGTERM', stopInput);
    restoreConsole();
    input.close();
    await runtime.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(encode(errorResponse(error)) + '\n');
  process.exitCode = 1;
});
