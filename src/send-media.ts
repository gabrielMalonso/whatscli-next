import type { AnyMessageContent, proto, WAMessage, WASocket } from 'baileys';
import { CommandError } from './errors.js';
import { forwardContext } from './forward.js';
import type { MediaTransfer } from './media-upload.js';
import { mentionedIn } from './mentions.js';
import type { Mentioned } from './mentions.js';
import type { Command } from './protocol.js';
import { stickerSize } from './sticker.js';
import type { Operation, RequestRecord } from './store-types.js';
import { checkVoiceFile } from './voice-message.js';

/** What goes in the message beside the file. */
export type FileContent = Pick<
  SendMediaCommand,
  | 'media'
  | 'mime'
  | 'caption'
  | 'fileName'
  | 'gif'
  | 'thumbnail'
  | 'width'
  | 'height'
  | 'seconds'
  | 'voice'
> & {
  /** Only a forward has these. */
  pages?: number;
  score?: number;
  /** Only of a sticker that came from a message: what its sender said about it. */
  marks?: Partial<proto.Message.IStickerMessage>;
} & Mentioned;

export type SendMediaCommand = Extract<Command, { command: 'send-media' }>;

/**
 * It failed before anything could leave, and that is proven. Any other failure leaves the request
 * uncertain.
 */
export class NotSentError extends Error {
  constructor(
    readonly reason: 'upload-failed' | 'contact-changed' | 'contacts-busy',
    cause: unknown,
  ) {
    super('The message was not sent', { cause });
  }
}

function mediaOperation(
  command: SendMediaCommand,
): Extract<Operation, { kind: 'send-media' }> {
  const {
    jid,
    media,
    mime,
    fileName,
    caption,
    bytes,
    sha256,
    gif,
    voice,
    quote,
  } = command;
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
    ...(voice ? { voice: true } : {}),
    ...mentionedIn(command),
    ...(quote ? { quote } : {}),
  };
}

/**
 * What the client did not measure goes as null, never left out: for a missing value the SDK
 * writes the plain file to the temporary directory to measure it itself.
 */
export function fileContent(
  command: FileContent,
  file: Buffer,
  /** Only of a sticker. */
  sound?: Buffer,
): AnyMessageContent {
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
    audio: {
      audio: file,
      mimetype,
      seconds,
      ptt: command.voice !== undefined,
      ...(command.voice ?? {}),
    },
    document: {
      document: file,
      mimetype,
      fileName: command.fileName ?? 'file',
      ...caption,
      ...(look.jpegThumbnail ? { jpegThumbnail: look.jpegThumbnail } : {}),
      ...(command.pages ? { pageCount: command.pages } : {}),
    },
    // Whether it moves, the SDK reads from the bytes, in memory.
    sticker: {
      ...command.marks,
      sticker: file,
      mimetype,
      width: look.width,
      height: look.height,
      // The SDK reads its type and length, in memory too.
      ...(sound ? { sound } : {}),
    },
  }[media];
  // eslint-disable-next-line no-restricted-syntax -- The SDK takes null for "not known"; its types only know a missing value.
  return {
    ...content,
    ...forwardContext(command),
  } as unknown as AnyMessageContent;
}

type Invoke = (
  messageId: string | null,
  destination: string,
  options: object,
) => Promise<WAMessage | undefined>;

type Prepared = {
  operation: Operation;
  content: AnyMessageContent;
  file?: Buffer;
  /** The second file of a sticker. */
  sound?: Buffer;
};
type Sent = { record: RequestRecord; file?: Buffer; sound?: Buffer };

type MediaJob = {
  /** What the caller asked, to compare with an earlier use of the key. */
  operation: Operation;
  /** Runs only for a new key. `hold` takes the one place for files, or refuses. */
  prepare: (hold: () => void) => Promise<Prepared>;
  /** Refuses what may have changed; runs before `prepare` and again before the intent. */
  check?: () => void;
  phase?: MediaTransfer['phase'];
};

export type MediaSending = {
  /** Fails while there is no connection. */
  connected: () => WASocket;
  /** Records and invokes, as for any send. */
  perform: (steps: {
    operation: Operation;
    check?: () => void;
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
   * file is here whole.
   */
  send(command: SendMediaCommand, sending: MediaSending): Promise<Sent> {
    const { transfer } = command;
    if (!transfer)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'send-media needs the runtime socket',
      );
    const operation = mediaOperation(command);
    return this.run(
      {
        operation,
        prepare: async (hold) => {
          hold();
          const file = await transfer.receive(this.stop);
          if (command.voice) checkVoiceFile(file);
          const size = command.media === 'sticker' ? stickerSize(file) : {};
          const content = fileContent({ ...command, ...size }, file);
          return { operation, content, file };
        },
        phase: (...told) => transfer.phase(...told),
      },
      sending,
    );
  }

  /** Records and sends what `prepare` brings. Returns the file too, once handed to WhatsApp. */
  async run(
    { operation, prepare, phase, check }: MediaJob,
    { connected, perform }: MediaSending,
  ): Promise<Sent> {
    let prepared: Prepared | undefined;
    let mine = false;
    const hold = () => {
      if (this.busy)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Another file is being sent; try again when it ends. Nothing was sent',
          { details: { reason: 'too-many-uploads' } },
        );
      this.busy = mine = true;
    };
    try {
      const record = await perform({
        operation,
        ...(check ? { check } : {}),
        prepare: async () => {
          try {
            prepared = await prepare(hold);
          } catch (error) {
            // Before the key is free: who waits for it must find the place free too.
            if (mine) this.busy = mine = false;
            throw error;
          }
          return prepared.operation;
        },
        invoke: async (messageId, destination, options) => {
          if (!prepared) throw new Error('Missing prepared content');
          phase?.('recorded', { messageId });
          const socket = connected();
          let step: 'uploading' | 'sending' = 'uploading';
          const files = prepared.sound ? 2 : 1;
          const upload = this.upload(socket, files, () => {
            step = 'sending';
            phase?.('uploaded');
          });
          // The SDK lets these options replace its own upload, which its types do not say.
          const watched: object = { ...options, upload: upload.run };
          const signs = setInterval(() => phase?.(step), SIGN_MS);
          try {
            return await socket.sendMessage(
              destination,
              prepared.content,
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
      const { file, sound } = prepared ?? {};
      return file && record.attempt === 'sdk-returned'
        ? { record, file, ...(sound ? { sound } : {}) }
        : { record };
    } finally {
      if (mine) this.busy = false;
    }
  }

  /**
   * The SDK's own upload, watched. The SDK builds the message only from what an upload returns,
   * and sends it after that: with one that failed before all the files ended well, nothing was sent.
   */
  private upload(socket: WASocket, files: number, done: () => void) {
    let left = files;
    let failed = false;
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
        if (--left === 0) done();
        return uploaded;
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        stop.removeEventListener('abort', stopped);
      }
    };
    return { run, failed: () => failed && left > 0 };
  }
}
