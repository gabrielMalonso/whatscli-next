import type { WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { MediaKeeper } from './media-keeper.js';
import type { KeeperIO } from './media-keeper.js';
import { MediaLibrary } from './media-library.js';
import {
  MAX_FILE_BYTES,
  MAX_MEDIA_STREAMS,
  mediaContent,
  MediaStream,
  saveMedia,
} from './media.js';
import { byteCount, isViewOnce } from './output.js';
import type { Command } from './protocol.js';
import type { Store } from './store.js';

type Media = {
  message: WAMessage;
  media: ReturnType<typeof mediaContent>;
  /** The size, as the sender declared it. */
  declared: number | null;
};
type StoredFile = NonNullable<Awaited<ReturnType<MediaLibrary['read']>>>;

type Source = {
  /** False with --offline. */
  network: boolean;
  /** Connected, and done with what waited while offline. */
  ready(): boolean;
  reupload(message: WAMessage): Promise<WAMessage>;
  /** Without it, files are served but none is kept by itself. */
  keep: boolean;
  io?: Partial<KeeperIO> | undefined;
};

/** Everything the runtime does with media: `download`, its streams, and the kept files. */
export class MediaService {
  /** Ends transfers, which would otherwise hold the shutdown. */
  private readonly ending = new AbortController();
  private readonly keeper: MediaKeeper;
  private streams = 0;

  constructor(
    private readonly store: Store,
    private readonly source: Source,
  ) {
    const library = new MediaLibrary(store.directory);
    this.keeper = new MediaKeeper(
      store,
      library,
      {
        now: Date.now,
        schedule(callback, delay) {
          const timer = setTimeout(callback, delay);
          return () => clearTimeout(timer);
        },
        freeBytes: () => library.freeBytes(),
        ...source.io,
      },
      () => source.ready(),
    );
  }

  start(): void {
    if (this.source.keep) this.keeper.start();
  }

  /** Something may have arrived, or the connection changed. */
  wake(): void {
    this.keeper.wake();
  }

  stop(): void {
    this.ending.abort(
      new CommandError('PRECONDITION_FAILED', 'Daemon is stopping'),
    );
  }

  close(): Promise<void> {
    return this.keeper.close();
  }

  summary() {
    return this.keeper.summary();
  }

  command(action: 'status' | 'on' | 'off') {
    if (action !== 'status') this.keeper.switch(action === 'on');
    return this.keeper.status();
  }

  async download(
    command: Extract<Command, { command: 'download' }>,
    left: AbortSignal | undefined,
  ) {
    const message = this.store.mediaMessage({
      ...command,
      id: command.messageId,
    });
    const media = mediaContent(message);
    const declared = byteCount(media.fileLength);
    if (declared !== null && declared > MAX_FILE_BYTES)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Media exceeds the 64 MiB limit',
      );
    const streamed = 'stream' in command;
    if (streamed && isViewOnce(message.message))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'This message can be seen once, on the phone only',
        { details: { reason: 'view-once' } },
      );
    if (streamed && this.streams >= MAX_MEDIA_STREAMS)
      throw new CommandError(
        'PRECONDITION_FAILED',
        `Already streaming ${MAX_MEDIA_STREAMS} files; try again when one ends`,
        { details: { reason: 'too-many-media-streams' } },
      );
    const source = { message, media, declared };
    if (!streamed) {
      const stored = await this.stored(source);
      try {
        return await saveMedia(command.path, async () =>
          (
            await this.open(source, stored, {
              reupload: true,
              cancel: this.ending.signal,
            })
          ).chunks(),
        );
      } finally {
        stored?.source.destroy();
      }
    }
    this.streams++;
    let held = true;
    const onEnd = () => {
      if (held) this.streams--;
      held = false;
    };
    try {
      return await this.open(source, await this.stored(source), {
        reupload: command.reupload === true,
        cancel: left
          ? AbortSignal.any([left, this.ending.signal])
          : this.ending.signal,
        onEnd,
      });
    } catch (error) {
      onEnd();
      throw error;
    }
  }

  private async stored(source: Media): Promise<StoredFile | undefined> {
    const stored = await this.keeper.stored(source);
    if (!stored && !this.source.network)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Media download requires network access; restart without --offline',
      );
    return stored;
  }

  private open(
    { message, media, declared }: Media,
    stored: StoredFile | undefined,
    {
      reupload,
      ...options
    }: { reupload: boolean; cancel: AbortSignal; onEnd?: () => void },
  ): Promise<MediaStream> {
    const mimetype = media.mimetype ?? null;
    if (stored)
      return MediaStream.stored(stored.source, {
        ...options,
        data: { mimetype, bytes: stored.bytes },
      });
    return MediaStream.open(message, {
      ...options,
      data: { mimetype, bytes: declared },
      keep: (chunks) => this.keeper.keep({ message, media }, chunks),
      ...(reupload
        ? { reupload: (item: WAMessage) => this.source.reupload(item) }
        : {}),
    });
  }
}
