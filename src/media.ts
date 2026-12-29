import { createHash } from 'node:crypto';
import { constants, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  assertMediaContent,
  downloadMediaMessage,
  normalizeMessageContent,
} from 'baileys';
import type { WAMessage } from 'baileys';
import { CommandError, errorResponse } from './errors.js';
import { MAX_FILE_BYTES } from './media-request.js';

/** Streams at once, so that media never crowds out the other commands. */
export const MAX_MEDIA_STREAMS = 3;
/**
 * The SDK waits for the phone without a limit. This is what it gives any other answer
 * (`defaultQueryTimeoutMs`), and it ends before the CLI's own 120 s.
 */
const REUPLOAD_MS = 60_000;
/** Without a byte from WhatsApp for this long, the transfer is over. */
const IDLE_MS = 60_000;

/** The media of a message, as the sender described it. */
export function mediaContent(message: WAMessage) {
  try {
    const content = normalizeMessageContent(message.message);
    // downloadMediaMessage takes a video note; the SDK's check omits it.
    return content?.ptvMessage ?? assertMediaContent(content);
  } catch {
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Message has no downloadable media',
    );
  }
}

type OpenFailures = Record<
  string,
  [reason: string, code: CommandError['code'], message: string]
>;
const inputFailures: OpenFailures = {
  ENOENT: [
    'file-not-found',
    'INVALID_ARGUMENT',
    'File to send does not exist; nothing was sent',
  ],
  EACCES: [
    'file-not-readable',
    'UNKNOWN',
    'File to send is not readable; nothing was sent',
  ],
};
const outputFailures: OpenFailures = {
  EEXIST: [
    'output-exists',
    'PRECONDITION_FAILED',
    'Output path already exists and was not changed; choose a new --out',
  ],
  ENOENT: [
    'output-directory-missing',
    'UNKNOWN',
    'Output directory does not exist',
  ],
};

/**
 * Names a known open() failure without its path or system text. All were
 * UNKNOWN before they had a reason; the owner approved a new code only for
 * file-not-found and output-exists (docs/decisions.md, additive output).
 */
function openFailure(failures: OpenFailures) {
  return (cause: unknown): never => {
    const known =
      cause instanceof Error && 'code' in cause
        ? failures[String(cause.code)]
        : undefined;
    if (!known) throw cause;
    const [reason, code, message] = known;
    throw new CommandError(code, message, { cause, details: { reason } });
  };
}

/** Read one bounded immutable byte snapshot, so persisted hashes describe the actual send. */
export async function prepareFile(
  path: string,
  maxBytes = MAX_FILE_BYTES,
  tooLarge?: () => CommandError,
) {
  if (!isAbsolute(path))
    throw new CommandError('INVALID_ARGUMENT', 'File path must be absolute');
  // Opening a named pipe without O_NONBLOCK waits for a writer, and that wait
  // would also hold shutdown. Regular files read the same either way.
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK,
  ).catch(openFailure(inputFailures));
  try {
    const stat = await file.stat();
    if (tooLarge && stat.isFile() && stat.size > maxBytes) throw tooLarge();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Expected a regular file up to 64 MiB',
      );
    const buffer = await file.readFile();
    if (buffer.length > maxBytes)
      throw (
        tooLarge?.() ??
        new CommandError(
          'PRECONDITION_FAILED',
          'File grew beyond the 64 MiB limit',
        )
      );
    return {
      buffer,
      bytes: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    };
  } finally {
    await file.close();
  }
}

/** Never overwrite output. Failed/partial files remain private and are identified in the error. */
export async function saveMedia(
  path: string,
  source: () => Promise<Readable | AsyncIterable<Buffer>>,
  maxBytes = MAX_FILE_BYTES,
) {
  if (!isAbsolute(path))
    throw new CommandError('INVALID_ARGUMENT', 'Output path must be absolute');
  const file = await open(path, 'wx', 0o600).catch(openFailure(outputFailures));
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    const stream = await source();
    const bound = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          next(new Error('Media exceeds the download limit'));
          return;
        }
        hash.update(chunk);
        next(null, chunk);
      },
    });
    await pipeline(stream, bound, file.createWriteStream());
    return { path, bytes, sha256: hash.digest('hex') };
  } catch (cause) {
    const known = cause instanceof CommandError ? cause : undefined;
    // Only the wait that used to have no end has its own code; the others keep UNKNOWN.
    const late = known?.code === 'TIMEOUT';
    throw new CommandError(
      late ? 'TIMEOUT' : 'UNKNOWN',
      late
        ? `${known.message}. Partial file preserved at the requested output path; choose a new --out to try again`
        : 'Download failed; partial file preserved at the requested output path',
      { cause, ...(known?.details ? { details: known.details } : {}) },
    );
  } finally {
    await file.close();
  }
}

const mediaErrors = {
  expired: (cause: unknown) =>
    new CommandError(
      'PRECONDITION_FAILED',
      'WhatsApp no longer has this file. The phone may still have it: ask again with reupload',
      { cause, details: { reason: 'media-expired' } },
    ),
  unavailable: (cause: unknown) =>
    new CommandError(
      'UNKNOWN',
      'WhatsApp no longer has this file and the phone could not send it again',
      { cause, details: { reason: 'media-unavailable' } },
    ),
  phone: () =>
    new CommandError(
      'TIMEOUT',
      'The phone did not send the file again in time. It may still arrive, so a later attempt can work',
      { details: { reason: 'media-reupload-timeout' } },
    ),
  stalled: () =>
    new CommandError('TIMEOUT', 'WhatsApp stopped sending the file', {
      details: { reason: 'media-stalled' },
    }),
};

/** The HTTP status of a failed fetch, or the phone's answer as the SDK maps it. */
const statusOf = (error: unknown): unknown =>
  (error as { output?: { statusCode?: unknown } } | null)?.output?.statusCode;

type Chunks = AsyncGenerator<Buffer, void, void>;

/**
 * One media file on its way from WhatsApp or from the kept files, decrypted. The SDK
 * checks the file's MAC only at its end: until `chunks` finishes without an error, the bytes
 * are not to be trusted.
 */
export class MediaStream {
  /** Aborts when the transfer ends, for any reason. */
  readonly signal: AbortSignal;
  private readonly end = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private source: Readable | undefined;
  private keep: ((chunks: Chunks) => Chunks) | undefined;

  private constructor(
    /** As the sender declared them. */
    readonly data: { mimetype: string | null; bytes: number | null },
    cancel: AbortSignal | undefined,
    onEnd: () => void,
    private readonly limits: { idle: number; phone: number },
  ) {
    this.signal = cancel
      ? AbortSignal.any([cancel, this.end.signal])
      : this.end.signal;
    if (this.signal.aborted) onEnd();
    else this.signal.addEventListener('abort', onEnd, { once: true });
  }

  /** A kept file, already checked. */
  static async stored(
    source: Readable,
    options: {
      data: MediaStream['data'];
      cancel?: AbortSignal | undefined;
      onEnd?: () => void;
    },
  ): Promise<MediaStream> {
    const media = new MediaStream(
      options.data,
      options.cancel,
      options.onEnd ?? (() => {}),
      { idle: IDLE_MS, phone: REUPLOAD_MS },
    );
    media.use(source);
    return media;
  }

  /** `reupload` asks the phone to send an expired file again; without it, that is refused. */
  static async open(
    message: WAMessage,
    options: {
      data: MediaStream['data'];
      reupload?: (message: WAMessage) => Promise<WAMessage>;
      /** Sees every chunk on its way, to keep a copy. */
      keep?: (chunks: Chunks) => Chunks;
      cancel?: AbortSignal | undefined;
      onEnd?: () => void;
      limits?: Partial<MediaStream['limits']>;
    },
  ): Promise<MediaStream> {
    const media = new MediaStream(
      options.data,
      options.cancel,
      options.onEnd ?? (() => {}),
      {
        idle: IDLE_MS,
        phone: REUPLOAD_MS,
        ...options.limits,
      },
    );
    media.keep = options.keep;
    try {
      media.wait(media.limits.idle, mediaErrors.stalled);
      const source = await media.race(
        media.bring(message, options.reupload),
        // Too late to be used: do not leave it open.
        (late) => late.destroy(),
      );
      media.use(source);
      return media;
    } catch (error) {
      media.close();
      throw error;
    } finally {
      clearTimeout(media.timer);
    }
  }

  private use(source: Readable): void {
    this.source = source;
    // Destroying it later is not an error anyone waits for.
    source.on('error', () => {});
    if (this.signal.aborted) source.destroy();
    this.signal.addEventListener('abort', () => source.destroy(), {
      once: true,
    });
  }

  chunks(): Chunks {
    const chunks = this.read();
    return this.keep ? this.keep(chunks) : chunks;
  }

  /** Pulls from WhatsApp only as fast as it is read. */
  private async *read(): Chunks {
    const source = this.source![Symbol.asyncIterator]();
    let bytes = 0;
    try {
      for (;;) {
        // Only waiting for WhatsApp counts, not a reader that takes its time.
        this.wait(this.limits.idle, mediaErrors.stalled);
        const next = await this.race(
          source.next() as Promise<IteratorResult<Buffer>>,
        );
        clearTimeout(this.timer);
        if (next.done) return;
        bytes += next.value.length;
        if (bytes > MAX_FILE_BYTES)
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Media exceeds the 64 MiB limit',
            { details: { reason: 'media-too-large' } },
          );
        yield next.value;
      }
    } finally {
      this.close();
    }
  }

  /** Stops the transfer and frees its place. Safe to repeat. */
  close(): void {
    clearTimeout(this.timer);
    this.end.abort(new CommandError('UNKNOWN', 'Media transfer ended'));
  }

  /**
   * The SDK would ask the phone by itself, but only for 404 and 410: WhatsApp also answers
   * 403 for a file it no longer has. The phone is asked once at most.
   */
  private async bring(
    message: WAMessage,
    reupload?: (message: WAMessage) => Promise<WAMessage>,
  ): Promise<Readable> {
    const fetch = (item: WAMessage) =>
      downloadMediaMessage(item, 'stream', {
        options: { signal: this.signal },
      });
    const gone = (error: unknown) =>
      [403, 404, 410].includes(Number(statusOf(error)));
    try {
      return await fetch(message);
    } catch (error) {
      if (!gone(error)) throw error;
      if (!reupload) throw mediaErrors.expired(error);
    }
    const again = await this.askPhone(message, reupload);
    try {
      return await fetch(again);
    } catch (error) {
      throw gone(error) ? mediaErrors.unavailable(error) : error;
    }
  }

  private async askPhone(
    message: WAMessage,
    reupload: (message: WAMessage) => Promise<WAMessage>,
  ): Promise<WAMessage> {
    this.wait(this.limits.phone, mediaErrors.phone);
    try {
      // The SDK keeps listening after the limit and stores a late answer.
      return await this.race(reupload(message));
    } catch (error) {
      throw [400, 404, 412, 418].includes(Number(statusOf(error)))
        ? mediaErrors.unavailable(error)
        : error;
    } finally {
      this.wait(this.limits.idle, mediaErrors.stalled);
    }
  }

  private wait(ms: number, error: () => CommandError): void {
    clearTimeout(this.timer);
    if (this.signal.aborted) return;
    this.timer = setTimeout(() => this.end.abort(error()), ms);
  }

  /** Settles with the work, or with why the transfer ended first. */
  private race<T>(work: Promise<T>, late?: (value: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const { signal } = this;
      const ended = () => reject(signal.reason);
      if (signal.aborted) ended();
      else signal.addEventListener('abort', ended, { once: true });
      work
        .then(
          (value) => {
            if (signal.aborted) late?.(value);
            resolve(value);
          },
          // An aborted fetch fails in its own words; the reason says more.
          (error: unknown) => reject(signal.aborted ? signal.reason : error),
        )
        .finally(() => signal.removeEventListener('abort', ended));
    });
  }
}

/**
 * Writes the body of a streamed answer, after its header line: blocks of a 4-byte big-endian
 * length and that many bytes, an empty block, and a last JSON line that says whether the
 * whole file arrived intact. Resolves with that line's error, if any.
 */
export async function writeMedia(
  media: MediaStream,
  id: string,
  write: (data: Buffer | string) => Promise<void>,
): Promise<unknown> {
  const hash = createHash('sha256');
  let bytes = 0;
  let failure: { error: unknown } | undefined;
  const block = (length: number) => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(length);
    return header;
  };
  try {
    for await (const chunk of media.chunks()) {
      bytes += chunk.length;
      hash.update(chunk);
      // In one write: a transfer cut between the two would leave a block without its bytes.
      await write(Buffer.concat([block(chunk.length), chunk]));
    }
  } catch (error) {
    // A wait that was cut short only says so; the reason is why.
    failure = {
      error:
        error instanceof Error && error.name === 'AbortError'
          ? media.signal.reason
          : error,
    };
  }
  await write(block(0));
  await write(
    JSON.stringify({
      id,
      ...(failure
        ? errorResponse(failure.error)
        : { ok: true, data: { bytes, sha256: hash.digest('hex') } }),
    }) + '\n',
  );
  return failure?.error;
}
