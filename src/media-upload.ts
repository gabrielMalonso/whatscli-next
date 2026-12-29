import { createHash } from 'node:crypto';
import type { Socket } from 'node:net';
import { CommandError } from './errors.js';

/** Blocks a client may send at once; also the most this reads beyond what it keeps. */
const MAX_BLOCK_BYTES = 1024 * 1024;
/** Without a byte from the client for this long, the transfer is over. */
const IDLE_MS = 60_000;

type Phase = 'recorded' | 'uploading' | 'uploaded' | 'sending';

/** The file of a request on its way in, and what the client hears meanwhile. */
export type MediaTransfer = {
  /** Asks for the bytes. Resolves only with the whole file that was announced. */
  receive(stop: AbortSignal): Promise<Buffer>;
  /** Tells the client how far the send is. Never fails. */
  phase(name: Phase, data?: Record<string, unknown>): void;
};

const failure = (reason: string, message: string) =>
  new CommandError('PRECONDITION_FAILED', `${message}; nothing was sent`, {
    details: { reason },
  });

/**
 * Reads a file from the socket after its request line: blocks of a 4-byte big-endian length and
 * that many bytes, and an empty block at the end, as `writeMedia` sends them. The file stays in
 * memory only.
 */
export class MediaUpload implements MediaTransfer {
  /** `early` is what came right after the request line. */
  constructor(
    private readonly client: Socket,
    private readonly id: string,
    private readonly file: { bytes: number; sha256: string; voice?: object },
    private readonly early: Buffer,
    private readonly idle = IDLE_MS,
  ) {
    // Nothing is read, and so nothing is held, before someone wants it.
    client.pause();
  }

  receive(stop: AbortSignal): Promise<Buffer> {
    const { client } = this;
    const read = this.reader();
    return new Promise<Buffer>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const end = (settle: () => void) => {
        clearTimeout(timer);
        client.off('data', take);
        client.off('end', gone);
        client.off('close', gone);
        stop.removeEventListener('abort', stopped);
        // What still comes is thrown away, so that the answer can reach the client.
        client.resume();
        settle();
      };
      const take = (chunk: Buffer) => {
        clearTimeout(timer);
        timer = setTimeout(stalled, this.idle);
        try {
          const file = read(chunk);
          if (file) end(() => resolve(file));
        } catch (error) {
          end(() => reject(error));
        }
      };
      const gone = () =>
        end(() =>
          reject(failure('upload-incomplete', 'The file did not arrive whole')),
        );
      const stalled = () =>
        end(() => reject(failure('upload-stalled', 'The file stopped coming')));
      const stopped = () => end(() => reject(stop.reason));
      if (stop.aborted) return stopped();
      if (client.destroyed) return gone();
      stop.addEventListener('abort', stopped, { once: true });
      client.on('data', take);
      client.on('end', gone);
      client.on('close', gone);
      // An older runtime ignores `voice` and would send a sound file: without the word here, the
      // client leaves before the bytes.
      this.tell({
        ok: true,
        ready: true,
        ...(this.file.voice ? { voice: true } : {}),
      });
      client.resume();
      take(this.early);
    }).then((file) => {
      // The upload to WhatsApp has its own limits, and may take longer than an idle client may.
      client.setTimeout(0);
      this.tell({ phase: 'received' });
      return file;
    });
  }

  phase(name: Phase, data: Record<string, unknown> = {}) {
    this.tell({ phase: name, ...data });
  }

  private tell(line: Record<string, unknown>): void {
    if (this.client.writable)
      this.client.write(`${JSON.stringify({ id: this.id, ...line })}\n`);
  }

  /** Takes the bytes in any cut; returns the file once it is whole and the one announced. */
  private reader(): (chunk: Buffer) => Buffer | undefined {
    const { bytes, sha256 } = this.file;
    const mismatch = () =>
      failure(
        'upload-mismatch',
        'The bytes are not the file that was announced',
      );
    const file = Buffer.allocUnsafe(bytes);
    const header = Buffer.alloc(4);
    let filled = 0;
    let headerFilled = 0;
    let left = 0;
    return (chunk) => {
      for (let at = 0; at < chunk.length;) {
        if (left) {
          const taken = chunk.copy(file, filled, at, at + left);
          filled += taken;
          left -= taken;
          at += taken;
          continue;
        }
        header[headerFilled++] = chunk[at++]!;
        if (headerFilled < 4) continue;
        headerFilled = 0;
        left = header.readUInt32BE();
        if (left > MAX_BLOCK_BYTES || filled + left > bytes) throw mismatch();
        if (left) continue;
        if (
          filled !== bytes ||
          createHash('sha256').update(file).digest('hex') !== sha256
        )
          throw mismatch();
        return file;
      }
      return undefined;
    };
  }
}
