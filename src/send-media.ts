import type { AnyMessageContent, WAMessage, WASocket } from 'baileys';
import { CommandError } from './errors.js';
import type { Command } from './protocol.js';
import type { Operation, RequestRecord } from './store-types.js';

export type SendMediaCommand = Extract<Command, { command: 'send-media' }>;

/**
 * The SDK failed before it could send the message, and that is proven. Any other failure leaves
 * the send uncertain.
 */
export class NotSentError extends Error {
  constructor(
    readonly reason: 'upload-failed',
    cause: unknown,
  ) {
    super('The message was not sent', { cause });
  }
}

function mediaOperation(
  command: SendMediaCommand,
): Extract<Operation, { kind: 'send-media' }> {
  const { jid, media, mime, fileName, caption, bytes, sha256, gif, quote } =
    command;
  return {
    kind: 'send-media',
    jid,
    media,
    mime,
    caption,
    bytes,
    sha256,
    ...(fileName === undefined ? {} : { fileName }),
    ...(gif ? { gif } : {}),
    ...(quote ? { quote } : {}),
  };
}

/**
 * What the client did not measure goes as null, never left out: for a missing value the SDK
 * writes the plain file to the temporary directory to measure it itself.
 */
function contentOf(command: SendMediaCommand, file: Buffer): AnyMessageContent {
  const { media, mime: mimetype } = command;
  const caption = command.caption ? { caption: command.caption } : {};
  const seconds = command.seconds ?? null;
  const look = {
    jpegThumbnail: command.thumbnail
      ? Buffer.from(command.thumbnail, 'base64')
      : null,
    width: command.width ?? null,
    height: command.height ?? null,
  };
  const content = {
    image: { image: file, mimetype, ...caption, ...look },
    video: {
      video: file,
      mimetype,
      ...caption,
      ...look,
      seconds,
      ...(command.gif ? { gifPlayback: true } : {}),
    },
    audio: { audio: file, mimetype, seconds, ptt: false },
    document: {
      document: file,
      mimetype,
      fileName: command.fileName ?? 'file',
      ...caption,
    },
  }[media];
  // The SDK takes null for "not known"; its types only know a missing value.
  return content as unknown as AnyMessageContent;
}

type Invoke = (
  messageId: string | null,
  destination: string,
  options: object,
) => Promise<WAMessage | undefined>;

export type MediaSending = {
  /** Fails while there is no connection. */
  connected: () => WASocket;
  /** Records and invokes, as for any send. */
  perform: (steps: {
    operation: Operation;
    prepare: () => Promise<Operation>;
    invoke: Invoke;
  }) => Promise<RequestRecord>;
};

/** A long send says that it goes on, so a client can tell it from a runtime that hangs. */
const SIGN_MS = 30_000;

/** Sends the files a client brings over the socket, one at a time: each stays in memory. */
export class MediaSender {
  private busy = false;

  /** `stop` ends the transfers, which would otherwise hold the shutdown. */
  constructor(private readonly stop: AbortSignal) {}

  /**
   * The bytes are asked for only when the key is new, and the intent is recorded only once the
   * file is here whole. Returns the file too when its message was handed to WhatsApp.
   */
  async send(
    command: SendMediaCommand,
    { connected, perform }: MediaSending,
  ): Promise<{ record: RequestRecord; file?: Buffer }> {
    const { transfer } = command;
    if (!transfer)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'send-media needs the runtime socket',
      );
    const operation = mediaOperation(command);
    let file: Buffer | undefined;
    let mine = false;
    try {
      const record = await perform({
        operation,
        prepare: async () => {
          if (this.busy)
            throw new CommandError(
              'PRECONDITION_FAILED',
              'Another file is being sent; try again when it ends. Nothing was sent',
              { details: { reason: 'too-many-uploads' } },
            );
          this.busy = mine = true;
          try {
            file = await transfer.receive(this.stop);
          } catch (error) {
            // Before the key is free: who waits for it must find the place free too.
            this.busy = mine = false;
            throw error;
          }
          return operation;
        },
        invoke: async (messageId, destination, options) => {
          if (!file) throw new Error('Missing received file');
          transfer.phase('recorded', { messageId });
          const socket = connected();
          let step: 'uploading' | 'sending' = 'uploading';
          const upload = this.upload(socket, () => {
            step = 'sending';
            transfer.phase('uploaded');
          });
          // The SDK lets these options replace its own upload, which its types do not say.
          const watched: object = { ...options, upload: upload.run };
          const signs = setInterval(() => transfer.phase(step), SIGN_MS);
          try {
            return await socket.sendMessage(
              destination,
              contentOf(command, file),
              watched,
            );
          } catch (error) {
            throw upload.failed()
              ? new NotSentError('upload-failed', error)
              : error;
          } finally {
            clearInterval(signs);
          }
        },
      });
      return file && record.attempt === 'sdk-returned'
        ? { record, file }
        : { record };
    } finally {
      if (mine) this.busy = false;
    }
  }

  /**
   * The SDK's own upload, watched. The SDK builds the message only from what an upload returns,
   * and sends it after that: with one that failed and none that ended well, nothing was sent.
   */
  private upload(socket: WASocket, done: () => void) {
    let state: 'none' | 'failed' | 'done' = 'none';
    const { stop } = this;
    const run: WASocket['waUploadToServer'] = async (...args) => {
      let stopped = () => {};
      try {
        const uploaded = await Promise.race([
          socket.waUploadToServer(...args),
          new Promise<never>((_, reject) => {
            stopped = () => reject(stop.reason);
            if (stop.aborted) stopped();
            else stop.addEventListener('abort', stopped, { once: true });
          }),
        ]);
        state = 'done';
        done();
        return uploaded;
      } catch (error) {
        if (state === 'none') state = 'failed';
        throw error;
      } finally {
        stop.removeEventListener('abort', stopped);
      }
    };
    return { run, failed: () => state === 'failed' };
  }
}
