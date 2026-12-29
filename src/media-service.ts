import { Readable } from 'node:stream';
import type { WAMessage, WASocket } from 'baileys';
import type { DatabaseSync } from 'node:sqlite';
import { createBackup } from './backup.js';
import { dirname } from 'node:path';
import { CommandError } from './errors.js';
import { FavoriteStickers } from './favorite-stickers.js';
import { checkUnchanged, forwardedMessage, textContent } from './forward.js';
import { sha256Of } from './media-facts.js';
import { MediaKeeper } from './media-keeper.js';
import type { KeeperIO } from './media-keeper.js';
import { MediaLibrary } from './media-library.js';
import { MAX_FILE_BYTES } from './media-request.js';
import {
  MAX_MEDIA_STREAMS,
  mediaContent,
  MediaStream,
  prepareFile,
  saveMedia,
} from './media.js';
import { byteCount, isViewOnce } from './output.js';
import type { Account } from './own-jids.js';
import { ProfilePictures } from './profile-pictures.js';
import type { Command } from './protocol.js';
import { fileContent, MediaSender } from './send-media.js';
import type {
  FileContent,
  MediaSending,
  SendMediaCommand,
} from './send-media.js';
import {
  MAX_STICKER_BYTES,
  STICKER_MIME,
  stickerSize,
  stickerTooLarge,
} from './sticker.js';
import { messageSticker, recentStickers } from './sent-stickers.js';
import type { RequestRecord, Store } from './store.js';

/** Left free by a backup with media. */
const SPARE_BYTES = 1024 ** 3;

type Media = {
  message: WAMessage;
  media: ReturnType<typeof mediaContent>;
  /** The size, as the sender declared it. */
  declared: number | null;
};
const mediaOf = (message: WAMessage): Media => {
  const media = mediaContent(message);
  return { message, media, declared: byteCount(media.fileLength) };
};
const notBrought = (reason: unknown, cause?: unknown) =>
  new CommandError(
    'PRECONDITION_FAILED',
    'The file could not be brought, so nothing was sent',
    { cause, details: { reason } },
  );
const notListed = () =>
  new CommandError(
    'PRECONDITION_FAILED',
    'No message or favorite here shows a sticker with that SHA-256. Use one that stickers lists, or send the file itself',
    { details: { reason: 'sticker-not-kept' } },
  );
type StoredFile = NonNullable<Awaited<ReturnType<MediaLibrary['read']>>>;

type Source = {
  /** False with --offline. */
  network: boolean;
  /** Connected, and done with what waited while offline. */
  ready(): boolean;
  /** Fails while there is no connection. */
  connected(): WASocket;
  me(): Account;
  /** Without it, files are served but none is kept by itself. */
  keep: boolean;
  io?: Partial<KeeperIO> | undefined;
};

/** Everything the runtime does with media: `download`, its streams, the kept files and the profile pictures. */
export class MediaService {
  /** Ends transfers, which would otherwise hold the shutdown. */
  private readonly ending = new AbortController();
  readonly pictures: ProfilePictures;
  private readonly keeper: MediaKeeper;
  private readonly favorites: FavoriteStickers;
  private readonly library: MediaLibrary;
  private readonly io: KeeperIO;
  private readonly sender = new MediaSender(this.ending.signal);
  /** The sent files being kept. */
  private own = Promise.resolve();
  private streams = 0;
  /** A backup is copying the kept files. */
  private copying = false;

  constructor(
    private readonly store: Store,
    private readonly source: Source,
  ) {
    const library = (this.library = new MediaLibrary(store.directory));
    this.io = {
      now: Date.now,
      schedule(callback, delay) {
        const timer = setTimeout(callback, delay);
        return () => clearTimeout(timer);
      },
      freeBytes: (directory) => library.freeBytes(directory),
      ...source.io,
    };
    this.keeper = new MediaKeeper(store, library, this.io, () =>
      source.ready(),
    );
    this.pictures = new ProfilePictures(store, source, this.io);
    this.favorites = new FavoriteStickers(
      store,
      this.keeper,
      library,
      source,
      this.io,
    );
  }

  start(): void {
    this.pictures.clean();
    if (this.source.keep) this.keeper.start();
  }

  /** The phone answered about the favorite stickers it was asked for. */
  stickerAnswer(message: WAMessage): void {
    this.favorites.answered(message);
  }

  /** Something may have arrived, or the connection changed. */
  wake(): void {
    this.keeper.wake();
    if (this.source.keep) this.favorites.wake();
  }

  stop(): void {
    this.ending.abort(
      new CommandError('PRECONDITION_FAILED', 'Daemon is stopping', {
        details: { reason: 'runtime-stopping' },
      }),
    );
  }

  async close(): Promise<void> {
    await Promise.all([
      this.keeper.close(),
      this.favorites.close(),
      this.pictures.close(),
      this.own,
    ]);
  }

  stickers({ list, limit }: Extract<Command, { command: 'stickers' }>) {
    return list === 'recent'
      ? recentStickers(this.store, limit)
      : this.favorites.list(limit);
  }

  summary() {
    return this.keeper.summary();
  }

  async command(command: Extract<Command, { command: 'media' }>) {
    if (command.action === 'delete-all') {
      if (this.copying)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'A backup is copying the kept files; nothing was deleted. Try again when it ends',
          { details: { reason: 'backup-in-progress' } },
        );
      let pictures = { deleted: 0, complete: true };
      const deleted = await this.keeper.deleteAll(command.confirmFiles, () => {
        pictures = this.pictures.deleteAll();
      });
      if (!pictures.complete)
        throw new CommandError(
          'LOCAL_STATE',
          'The kept files were deleted, but some profile pictures were not. The runtime tries again at its next start, or now with --confirm-files 0',
          { details: { reason: 'media-not-deleted' } },
        );
      return {
        ...deleted,
        deletedProfilePictures: pictures.deleted,
        ...this.keeper.status(),
      };
    }
    if (command.action !== 'status')
      this.keeper.switch(command.action === 'on');
    return this.keeper.status();
  }

  /** The SQLite backup, when asked with a checked copy of every kept file it names beside it. */
  backup(
    { path, withMedia }: Extract<Command, { command: 'backup' }>,
    databaseOnly: typeof createBackup,
  ): ReturnType<typeof createBackup> {
    return withMedia
      ? this.backupWithMedia(this.store.db, path)
      : databaseOnly(this.store.db, path);
  }

  private async backupWithMedia(source: DatabaseSync, directory: string) {
    const size = source
      .prepare(
        'SELECT page_count*page_size AS bytes FROM pragma_page_count, pragma_page_size',
      )
      .get()!;
    const needed =
      this.keeper.summary().bytes + Number(size.bytes) + SPARE_BYTES;
    let free = Infinity;
    try {
      free = this.io.freeBytes(dirname(directory));
    } catch {
      // The backup itself says what is wrong with the path.
    }
    if (free < needed)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Not enough free disk space for a backup with media; nothing was written. Free some space or choose another disk',
        {
          details: {
            reason: 'low-disk',
            neededBytes: needed,
            freeBytes: free,
          },
        },
      );
    this.copying = true;
    try {
      return await createBackup(
        source,
        directory,
        undefined,
        undefined,
        (names) => this.library.copyAll(names, directory, this.ending.signal),
      );
    } finally {
      this.copying = false;
    }
  }

  /** Sends a file, and keeps it as the received ones are. */
  send(
    command:
      | SendMediaCommand
      | Extract<Command, { command: 'send-sticker' | 'forward' }>,
    perform: MediaSending['perform'],
  ): Promise<RequestRecord> {
    switch (command.command) {
      case 'forward':
        return this.forward(command, perform);
      case 'send-sticker':
        return this.sticker(command, perform);
      case 'send-media':
        return this.keeping(this.sender.send(command, this.sending(perform)));
    }
  }

  /**
   * Sends a sticker. One that the account already has goes as it was; a file of this machine is
   * checked first.
   */
  private sticker(
    command: Extract<Command, { command: 'send-sticker' }>,
    perform: MediaSending['perform'],
  ) {
    const { jid, quote } = command;
    const path = 'path' in command ? command.path : undefined;
    const sticker = 'sticker' in command ? command.sticker : undefined;
    const select = () =>
      sticker === undefined ? undefined : this.known(sticker);
    const operation = {
      kind: 'send-media' as const,
      jid,
      media: 'sticker' as const,
      mime: STICKER_MIME,
      caption: '',
      bytes: 0,
      sha256: sticker ?? '',
      ...(path === undefined ? {} : { path }),
      ...(quote ? { quote } : {}),
    };
    return this.keeping(
      this.sender.run(
        {
          operation,
          // Its message may be deleted while the file or the route comes.
          check: () => void select(),
          prepare: async (hold) => {
            hold();
            const kept = select();
            const file = kept
              ? ((await this.library.whole(sticker!).catch(() => undefined)) ??
                (await this.bytes(kept.message)))
              : (await prepareFile(path!, MAX_STICKER_BYTES, stickerTooLarge))
                  .buffer;
            const sha256 = sha256Of(file);
            if (kept && sha256 !== sticker)
              throw new CommandError(
                'PRECONDITION_FAILED',
                'WhatsApp brought another file for that sticker; nothing was sent',
                { details: { reason: 'media-not-brought' } },
              );
            const look = kept?.media ?? {
              media: 'sticker' as const,
              mime: STICKER_MIME,
              ...stickerSize(file),
            };
            return {
              operation: { ...operation, bytes: file.length, sha256 },
              content: fileContent({ ...look, caption: '' }, file),
              file,
            };
          },
        },
        this.sending(perform),
      ),
    );
  }

  /** A sticker that a message or the favorites show, by the hash of its file. */
  private known(sha256: string): {
    media: Omit<FileContent, 'caption'>;
    message?: WAMessage;
  } {
    const media = this.favorites.find(sha256);
    const found = messageSticker(this.store, sha256) ?? (media && { media });
    if (!found) throw notListed();
    return found;
  }

  /**
   * Sends the content of a stored message again. Its file goes up anew: WhatsApp's old link
   * may no longer work for whoever gets it.
   */
  private forward(
    { jid, source }: Extract<Command, { command: 'forward' }>,
    perform: MediaSending['perform'],
  ) {
    const select = () => forwardedMessage(this.store, source);
    let selected: ReturnType<typeof select> | undefined;
    const operation = { kind: 'forward' as const, jid, source };
    return this.keeping(
      this.sender.run(
        {
          operation: { ...operation, text: '', score: 0 },
          // It may be deleted or edited while its file or the route comes.
          check: () => {
            const now = select();
            if (selected) checkUnchanged(selected, now);
          },
          prepare: async (hold) => {
            const { message, text, score, mentions, media } = (selected =
              select());
            const taken = { text, score, ...(mentions ? { mentions } : {}) };
            if (!media)
              return {
                operation: { ...operation, ...taken },
                content: textContent(taken),
              };
            hold();
            const file = await this.bytes(message);
            return {
              operation: {
                ...operation,
                ...taken,
                media: media.media,
                bytes: file.length,
                sha256: sha256Of(file),
              },
              content: fileContent({ ...media, ...taken, caption: text }, file),
              file,
            };
          },
        },
        this.sending(perform),
      ),
    );
  }

  private sending(perform: MediaSending['perform']): MediaSending {
    return { connected: () => this.source.connected(), perform };
  }

  private async keeping(
    sent: ReturnType<MediaSender['send']>,
  ): Promise<RequestRecord> {
    const { record, file } = await sent;
    if (file) this.own = this.own.then(() => this.keepSent(record, file));
    return record;
  }

  /** The whole file of a message: the kept one, or else from WhatsApp or the phone. */
  private async bytes(message: WAMessage | undefined): Promise<Buffer> {
    if (!message) throw notBrought('media-not-brought');
    const source = mediaOf(message);
    let stored: StoredFile | undefined;
    try {
      if (source.declared !== null && source.declared > MAX_FILE_BYTES)
        throw new CommandError('PRECONDITION_FAILED', 'Too large', {
          details: { reason: 'media-too-large' },
        });
      stored = await this.stored(source);
      const stream = await this.open(source, stored, {
        reupload: true,
        cancel: this.ending.signal,
      });
      const chunks: Buffer[] = [];
      for await (const chunk of stream.chunks()) chunks.push(chunk);
      return Buffer.concat(chunks);
    } catch (cause) {
      const known =
        cause instanceof CommandError ? cause.details?.reason : null;
      throw notBrought(known ?? 'media-not-brought', cause);
    } finally {
      stored?.source.destroy();
    }
  }

  /** The file is here already; without this it would be downloaded back, as any other. */
  private async keepSent(
    { route, operation, messageId }: RequestRecord,
    file: Buffer,
  ): Promise<void> {
    try {
      const message = this.store.mediaMessage({
        jid: route?.jid ?? operation.jid!,
        id: messageId!,
        fromMe: true,
      });
      const media = mediaContent(message);
      const copy = this.keeper.keep({ message, media }, Readable.from([file]));
      while (!(await copy.next()).done);
    } catch {
      // The keeper brings it later.
    }
  }

  async download(
    command: Extract<Command, { command: 'download' }>,
    left: AbortSignal | undefined,
  ) {
    if ('sticker' in command) return this.stickerFile(command, left);
    const message = this.store.mediaMessage({
      ...command,
      id: command.messageId,
    });
    const source = mediaOf(message);
    if (source.declared !== null && source.declared > MAX_FILE_BYTES)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Media exceeds the 64 MiB limit',
      );
    if (!('stream' in command)) {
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
    if (isViewOnce(message.message))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'This message can be seen once, on the phone only',
        { details: { reason: 'view-once' } },
      );
    return this.streaming(left, async (options) =>
      this.open(source, await this.stored(source), {
        reupload: command.reupload === true,
        ...options,
      }),
    );
  }

  /** The file of a sticker that `stickers` lists, for a client that draws it. */
  private stickerFile(
    { sticker, reupload }: { sticker: string; reupload?: boolean },
    left: AbortSignal | undefined,
  ) {
    const { message, media } = this.known(sticker);
    return this.streaming(left, async (options) => {
      // One that cannot be read is as if it were not here.
      const kept = await this.library.read(sticker).catch(() => undefined);
      if (kept)
        return MediaStream.stored(kept.source, {
          ...options,
          data: { mimetype: media.mime, bytes: kept.bytes },
        });
      if (!message) throw notListed();
      const source = mediaOf(message);
      return this.open(source, await this.stored(source), {
        reupload: reupload === true,
        ...options,
      });
    });
  }

  /** Takes one of the places for a stream until it ends. */
  private async streaming(
    left: AbortSignal | undefined,
    open: (options: {
      cancel: AbortSignal;
      onEnd: () => void;
    }) => Promise<MediaStream>,
  ): Promise<MediaStream> {
    if (this.streams >= MAX_MEDIA_STREAMS)
      throw new CommandError(
        'PRECONDITION_FAILED',
        `Already streaming ${MAX_MEDIA_STREAMS} files; try again when one ends`,
        { details: { reason: 'too-many-media-streams' } },
      );
    this.streams++;
    let held = true;
    const onEnd = () => {
      if (held) this.streams--;
      held = false;
    };
    try {
      return await open({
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
        ? {
            reupload: (item: WAMessage) =>
              this.source.connected().updateMediaMessage(item),
          }
        : {}),
    });
  }
}
