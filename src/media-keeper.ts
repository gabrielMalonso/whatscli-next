import { isGroupStatusMessage } from 'baileys';
import type { WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { KEPT } from './favorite-file.js';
import { chatKind } from './identity.js';
import type { MediaLibrary } from './media-library.js';
import { MAX_FILE_BYTES } from './media-request.js';
import { declaredHash, hex, httpStatus, linkExpiry } from './media-facts.js';
import type { Media } from './media-facts.js';
import { mediaContent, MediaStream } from './media.js';
import { byteCount, isViewOnce } from './output.js';
import { decodeMessage } from './store-codec.js';
import type { Store } from './store.js';
import { messageSound } from './sticker-sound.js';
import { noteOldSounds, noteSound } from './sticker-sounds.js';

const GIB = 1024 ** 3;
/** Below this much free disk nothing more is kept, until there is a little more again. */
const MIN_FREE_BYTES = 5 * GIB;
const RESUME_FREE_BYTES = 6 * GIB;
/**
 * Two places are for what arrived since the keeping began, the newest first. The third takes
 * what expires first, so media from before come one at a time.
 */
const RECENT_DOWNLOADS = 2;
const DOWNLOADS = 3;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RETRIES = [MINUTE, 10 * MINUTE, 60 * MINUTE, 6 * 60 * MINUTE];
/** About a month, as far ahead as the date in WhatsApp's links. */
const MAX_ATTEMPTS = 34;
/** The content will not change: a few tries tell a bad transfer from a bad file. */
const MAX_BAD_CONTENT = 3;
/** This many failures in a row are WhatsApp's or the network's, not the file's. */
const TROUBLE = 3;
/** Each slice of local work holds the runtime for a few milliseconds only. */
const FILL_ROWS = 2000;
const CHECK_FILES = 200;
const EXAMINE_ROWS = 25;

/**
 * `new`: noted by the database trigger, not looked at yet. `none`: nothing to keep (a quote,
 * a status, a channel, view-once or a deleted message). `deleted`: `media delete-all` took it. The others are what the names say.
 */
type MediaState =
  | 'new'
  | 'none'
  | 'queued'
  | 'stored'
  | 'expired'
  | 'too-large'
  | 'failed'
  | 'deleted';

export type KeeperIO = {
  now(): number;
  schedule(callback: () => void, delay: number): () => void;
  /** Of the data directory, or of another one. */
  freeBytes(directory?: string): number;
};

type Filled = { done: number; last: number };
type Pause = { until: number; length: number };
const NO_PAUSE: Pause = { until: 0, length: 0 };
const NO_TROUBLE = { failures: 0, rests: 0, rest: NO_PAUSE };
type Found = { message: WAMessage; media: Media };

/**
 * Keeps the account's media before WhatsApp loses them: downloads each once, stores it in the
 * library and remembers in the database which message has which file. A trigger notes new media
 * in the transaction that stores their message, so nothing here runs while receiving. It never
 * asks the phone, and deletes a kept file only in `deleteAll`.
 */
export class MediaKeeper {
  private readonly running = new Map<number, 'recent' | 'expiring'>();
  private readonly work = new Set<Promise<void>>();
  private stop = new AbortController();
  private closed = false;
  private started = false;
  private paused: 'low-disk' | 'storage-error' | null = null;
  /** After trouble with the disk, nothing is tried before this. */
  private diskPause = NO_PAUSE;
  /** The same for WhatsApp: failures in a row, and how many rests they already took. */
  private trouble = NO_TROUBLE;
  /** Deletions of everything, so that a copy on its way knows of one. */
  private erasures = 0;
  private erasing: Promise<void> = Promise.resolve();
  private timer: { at: number; cancel: () => void } | undefined;
  /** The last file compared with the disk at this start; undefined when all were. */
  private checked: string | undefined = '';

  constructor(
    private readonly store: Store,
    private readonly library: MediaLibrary,
    private readonly io: KeeperIO,
    /** Connected, and done with what waited while offline. */
    private readonly ready: () => boolean,
    /** A sticker with a sound was noted. `favorite-stickers.ts` brings that second file. */
    private readonly sound: () => void,
  ) {}

  get keeping(): boolean {
    return this.started && this.store.get('media', 'off') !== true;
  }

  start(): void {
    this.started = true;
    try {
      this.library.clean();
    } catch {
      // The runtime starts all the same; keeping the next file reports the trouble.
    }
    // A deletion that a stop or a disk interrupted.
    void this.erase().catch(() => {});
    this.wake();
  }

  /** Cheap enough to call after every event. */
  wake(delay = 500): void {
    if (!this.started || this.closed) return;
    const now = this.io.now();
    const at = now + delay;
    // A timer does not run while the computer sleeps: one long overdue is replaced.
    if (this.timer && this.timer.at <= at && this.timer.at > now - 5000) return;
    this.timer?.cancel();
    this.timer = {
      at,
      cancel: this.io.schedule(() => {
        this.timer = undefined;
        this.turn();
      }, delay),
    };
  }

  switch(on: boolean): void {
    this.store.set('media', 'off', on ? null : true);
    this.trouble = NO_TROUBLE;
    this.diskPause = NO_PAUSE;
    if (!on) {
      this.stop.abort();
      this.stop = new AbortController();
    }
    this.wake(0);
  }

  /** Deletes every kept file, if there are as many as the person was told, and stops keeping. */
  async deleteAll(confirmed: number, also: () => void) {
    const { files, bytes } = this.summary();
    if (files !== confirmed)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'The number of kept files is not the confirmed one; nothing was deleted. Turn the keeping off, so that only favorite stickers can still change it, read media status and have the person confirm the number again',
        { details: { reason: 'confirm-files', files } },
      );
    const undo = this.library.discardAll();
    try {
      this.store.transaction(() => {
        // Without its hash a message is not looked for again.
        this.store.db.exec(
          `UPDATE media_messages SET state='deleted',sha256=NULL WHERE sha256 IS NOT NULL;
          UPDATE favorite_stickers SET state='deleted'
            WHERE state<>'unsupported' OR ${KEPT};
          UPDATE sticker_sounds SET state='deleted';
          DELETE FROM media_files`,
        );
        this.store.set('media', 'off', true);
      });
    } catch (error) {
      undo();
      throw error;
    }
    this.erasures++;
    this.switch(false);
    also();
    try {
      await this.erase();
    } catch (cause) {
      throw new CommandError(
        'LOCAL_STATE',
        'Some files could not be deleted from media-deleted in the data directory. The runtime tries again at its next start, or now with --confirm-files 0',
        { cause, details: { reason: 'media-not-deleted' } },
      );
    }
    return { deletedFiles: files, deletedBytes: bytes };
  }

  /** One at a time, and never cut by a stop: it is short. */
  private erase(): Promise<void> {
    const work = this.erasing.then(() => this.library.erase());
    this.erasing = work.catch(() => {});
    return work;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.timer?.cancel();
    this.stop.abort();
    await Promise.all([...this.work, this.erasing]);
  }

  summary() {
    const states = this.states();
    const files = this.store.db
      .prepare(
        'SELECT count(*) AS files, COALESCE(sum(bytes),0) AS bytes FROM media_files',
      )
      .get()!;
    return {
      keeping: this.keeping,
      paused: this.keeping ? this.paused : null,
      files: Number(files.files),
      bytes: Number(files.bytes),
      queued: (states.get('queued') ?? 0) + (states.get('new') ?? 0),
    };
  }

  status() {
    const states = this.states();
    const refused = this.store.db
      .prepare(
        "SELECT http_status AS status, count(*) AS count FROM media_messages WHERE state='expired' AND http_status IS NOT NULL GROUP BY http_status",
      )
      .all();
    return {
      ...this.summary(),
      expired: states.get('expired') ?? 0,
      /** Of the expired, those WhatsApp refused although their link was not past its date. */
      refused: Object.fromEntries(
        refused.map((row) => [String(row.status), Number(row.count)]),
      ),
      tooLarge: states.get('too-large') ?? 0,
      failed: states.get('failed') ?? 0,
      deleted: states.get('deleted') ?? 0,
      freeBytes: this.io.freeBytes(),
      /** Set while the whole queue rests, after WhatsApp or the network failed it. */
      retryAt:
        this.left(this.trouble.rest) > 0 ? this.trouble.rest.until : null,
    };
  }

  /** The kept file of a message, checked; one that is missing or damaged is queued again. */
  async stored({ message, media }: Found) {
    const rowid = this.store.messageRowid(message.key);
    const row = rowid === undefined ? undefined : this.row(rowid);
    if (rowid === undefined || typeof row?.sha256 !== 'string')
      return undefined;
    const { sha256, state } = row;
    const current = state === 'stored';
    const declared = declaredHash(media);
    // An edit can bring another file.
    if (declared !== sha256 && (declared || !current)) {
      if (current) this.set(rowid, 'new');
      this.wake();
      return undefined;
    }
    let file: Awaited<ReturnType<MediaLibrary['read']>>;
    try {
      const { erasures } = this;
      file = await this.library.read(sha256);
      if (this.closed || erasures !== this.erasures) return file;
      if (file && !current) this.record(rowid, sha256, file.bytes);
      if (!file && current) this.lost(sha256);
    } catch {
      // A file that cannot be read is as if it were not here; one that was read is good.
    }
    this.wake();
    return file;
  }

  /**
   * Passes a download on unchanged, keeping a copy when it ends well. Trouble with the copy
   * never reaches whoever asked for the file.
   */
  async *keep(
    { message, media }: Found,
    chunks: AsyncIterable<Buffer>,
  ): AsyncGenerator<Buffer, void, void> {
    const rowid = this.wanted(message)
      ? this.store.messageRowid(message.key)
      : undefined;
    const { signal } = this.stop;
    const { erasures } = this;
    let copy =
      rowid === undefined || !this.keeping || !this.roomy()
        ? undefined
        : await this.local(() => this.library.receive());
    const written = async (chunk: Buffer) => {
      await copy!.write(chunk);
      return true;
    };
    const drop = async () => {
      await copy?.discard().catch(() => {});
      copy = undefined;
    };
    try {
      for await (const chunk of chunks) {
        if (copy && !(await this.local(() => written(chunk)))) await drop();
        yield chunk;
      }
      await this.local(async () => {
        // It may have been deleted, or have another file now.
        if (
          !copy ||
          this.closed ||
          signal.aborted ||
          !this.unchanged(rowid!, media)
        )
          return;
        const file = await copy.publish(declaredHash(media));
        // A deletion of everything took it too.
        if (erasures !== this.erasures) return;
        if (file && !this.closed && this.unchanged(rowid!, media))
          this.record(rowid!, file.sha256, file.bytes);
      });
    } finally {
      await drop();
    }
  }

  /** No favorite can be kept: the disk is full or in trouble. `media off` is not for them. */
  resting(): boolean {
    return !this.started || !this.roomy();
  }

  /** Keeps the file of a favorite, unless a deletion of everything came meanwhile. */
  async keepFile(sha256: string, file: Buffer): Promise<boolean> {
    const { erasures } = this;
    const copy = this.resting()
      ? undefined
      : await this.local(() => this.library.receive());
    if (!copy) return false;
    try {
      const kept = await this.local(async () => {
        await copy.write(file);
        const over = () => this.closed || erasures !== this.erasures;
        if (over() || !(await copy.publish(sha256)) || over()) return false;
        this.add(sha256, file.length);
        return true;
      });
      return kept === true;
    } finally {
      await copy.discard().catch(() => {});
    }
  }

  private add(sha256: string, bytes: number): void {
    this.store.db
      .prepare('INSERT OR REPLACE INTO media_files VALUES (?,?,?)')
      .run(sha256, bytes, this.io.now());
  }

  private record(rowid: number, sha256: string, bytes: number): void {
    this.store.transaction(() => {
      this.add(sha256, bytes);
      this.set(rowid, 'stored', { sha256 });
    });
  }

  private diskTrouble(): void {
    this.paused = 'storage-error';
    this.diskPause = this.pause(MINUTE);
  }

  /** Runs disk work; a failure pauses the keeping, unless a deletion of everything made it fail. */
  private async local<T>(work: () => Promise<T>): Promise<T | undefined> {
    const { erasures } = this;
    try {
      return await work();
    } catch {
      if (erasures === this.erasures) this.diskTrouble();
      return undefined;
    }
  }

  private roomy(): boolean {
    if (this.paused === 'storage-error' && this.left(this.diskPause) > 0)
      return false;
    const free = this.io.freeBytes();
    const least =
      this.paused === 'low-disk' ? RESUME_FREE_BYTES : MIN_FREE_BYTES;
    this.paused = free < least ? 'low-disk' : null;
    return this.paused === null;
  }

  private pause(length: number): Pause {
    return { until: this.io.now() + length, length };
  }

  /** What is left of a pause; none when the clock was set back past its start. */
  private left({ until, length }: Pause): number {
    const left = until - this.io.now();
    return left > length ? 0 : Math.max(left, 0);
  }

  /** One slice of local work, then the downloads that have a place. */
  private turn(): void {
    if (this.closed) return;
    try {
      const trouble = this.left(this.diskPause);
      if (this.paused === 'storage-error' && trouble > 0) {
        this.wake(trouble);
        return;
      }
      noteOldSounds(this.store, (id) => this.find(id)?.message);
      if (this.fill() || this.checkFiles() || this.examineNew()) {
        this.wake(1);
        return;
      }
      if (!this.keeping || !this.ready()) return;
      if (!this.roomy()) {
        this.wake(MINUTE);
        return;
      }
      const rest = this.left(this.trouble.rest);
      if (rest > 0) {
        this.wake(rest);
        return;
      }
      this.launch();
      const next = this.store.db
        .prepare(
          "SELECT min(next_at) AS at FROM media_messages WHERE state='queued' AND next_at>?",
        )
        .get(this.io.now())?.at;
      if (next != null)
        this.wake(Math.min(Math.max(Number(next) - this.io.now(), 1000), DAY));
    } catch {
      this.diskTrouble();
      this.wake(MINUTE);
    }
  }

  /** Once: notes the media stored before the trigger existed, up to `last`. */
  private fill(): boolean {
    const { db } = this.store;
    const { done, last } = this.store.get<Filled>('media', 'filled') ?? {
      done: 0,
      last: Number(
        db.prepare('SELECT max(rowid) AS last FROM messages').get()?.last ?? 0,
      ),
    };
    if (done >= last && this.store.get('media', 'filled')) return false;
    this.store.transaction(() => {
      db.prepare(
        `INSERT INTO media_messages(message_rowid,state) SELECT rowid,'new' FROM messages
          WHERE rowid>? AND rowid<=? AND instr(json,'"mediaKey"')
          AND NOT EXISTS (SELECT 1 FROM media_messages WHERE message_rowid=messages.rowid)`,
      ).run(done, done + FILL_ROWS);
      this.store.set('media', 'filled', { done: done + FILL_ROWS, last });
    });
    return true;
  }

  /** The disk is the truth: a restored database can name files that are not there. */
  private checkFiles(): boolean {
    if (this.checked === undefined) return false;
    const rows = this.store.db
      .prepare(
        'SELECT sha256,bytes FROM media_files WHERE sha256>? ORDER BY sha256 LIMIT ?',
      )
      .all(this.checked, CHECK_FILES);
    // Together: each transaction alone waits for the disk.
    this.store.transaction(() => {
      for (const row of rows)
        if (!this.has(String(row.sha256), Number(row.bytes)))
          this.lost(String(row.sha256));
    });
    this.checked =
      rows.length < CHECK_FILES ? undefined : String(rows.at(-1)!.sha256);
    // A file that was missing at an earlier start may be back.
    if (this.checked === undefined)
      this.store.db
        .prepare(
          "UPDATE media_messages SET state='new' WHERE sha256 IS NOT NULL AND state NOT IN ('stored','new')",
        )
        .run();
    return true;
  }

  /** One the disk does not answer for is left as it is. */
  private has(sha256: string, bytes?: number): boolean {
    try {
      return this.library.has(sha256, bytes);
    } catch {
      return true;
    }
  }

  /** A file that is missing or damaged. The messages remember its hash: if it comes back, it is still theirs. */
  lost(sha256: string): void {
    this.store.transaction(() => {
      this.store.db
        .prepare('DELETE FROM media_files WHERE sha256=?')
        .run(sha256);
      this.store.db
        .prepare(
          "UPDATE media_messages SET state='new',attempts=0,bad_content=0,next_at=0 WHERE sha256=? AND state='stored'",
        )
        .run(sha256);
    });
  }

  private examineNew(): boolean {
    const rows = this.store.db
      .prepare(
        "SELECT message_rowid AS id FROM media_messages WHERE state='new' LIMIT ?",
      )
      .all(EXAMINE_ROWS);
    if (rows.length)
      this.store.transaction(() => {
        for (const row of rows) this.examine(Number(row.id), true, true);
      });
    return rows.length > 0;
  }

  /** Decides what a message's media needs now; returned only when it can be downloaded. */
  private examine(rowid: number, onDisk = true, fresh = false) {
    const found = this.find(rowid);
    if (!found) {
      this.set(rowid, 'none');
      return undefined;
    }
    const { message, media } = found;
    if (noteSound(this.store, messageSound(message), fresh)) this.sound();
    if ((byteCount(media.fileLength) ?? 0) > MAX_FILE_BYTES) {
      this.set(rowid, 'too-large');
      return undefined;
    }
    const sentAt = Number(
      this.store.db
        .prepare('SELECT timestamp FROM messages WHERE rowid=?')
        .get(rowid)?.timestamp,
    );
    const expiresAt = linkExpiry(media, sentAt * 1000);
    if (this.alreadyKept(rowid, media)) return undefined;
    // The SDK refuses these before asking anyone.
    if (!('url' in media)) {
      this.set(rowid, 'failed', { expiresAt });
      return undefined;
    }
    const row = this.row(rowid);
    const back =
      onDisk &&
      typeof row?.sha256 === 'string' &&
      row.sha256 === declaredHash(media) &&
      this.has(row.sha256);
    if (!back && expiresAt !== null && expiresAt <= this.io.now()) {
      this.set(rowid, 'expired', { expiresAt });
      return undefined;
    }
    const nextAt = Number(row?.next_at ?? 0);
    this.set(rowid, 'queued', { expiresAt, nextAt });
    return { message, media };
  }

  /**
   * A forward of a file already here needs no download. The hash is only what the sender says,
   * so the encrypted file and its key must be the same ones too.
   */
  private alreadyKept(rowid: number, media: Media): boolean {
    const sha256 = declaredHash(media);
    const encrypted = hex(media.fileEncSha256);
    const key = hex(media.mediaKey);
    if (!sha256 || !encrypted || !key) return false;
    const twin = this.store.db
      .prepare(
        "SELECT message_rowid AS id FROM media_messages WHERE sha256=? AND state='stored' AND message_rowid<>? LIMIT 20",
      )
      .all(sha256, rowid)
      .some((row) => {
        const other = this.find(Number(row.id))?.media;
        return (
          other &&
          declaredHash(other) === sha256 &&
          hex(other.fileEncSha256) === encrypted &&
          hex(other.mediaKey) === key
        );
      });
    if (twin) this.set(rowid, 'stored', { sha256 });
    return twin;
  }

  private find(rowid: number): Found | undefined {
    const row = this.store.db
      .prepare('SELECT json FROM messages WHERE rowid=?')
      .get(rowid);
    if (!row) return undefined;
    // A row that cannot be read must not hold the others.
    try {
      const stored = decodeMessage(String(row.json));
      if (!this.wanted(stored) || this.store.deletion(stored.key))
        return undefined;
      const message = this.store.withOwnMedia(stored);
      return { message, media: mediaContent(message) };
    } catch {
      return undefined;
    }
  }

  private wanted(message: WAMessage): boolean {
    return (
      ['direct', 'group'].includes(chatKind(message.key.remoteJid ?? '')) &&
      !isGroupStatusMessage(message) &&
      !isViewOnce(message.message)
    );
  }

  private launch(): void {
    const before = this.store.get<Filled>('media', 'filled')?.last ?? 0;
    const due = (after: number, order: string) =>
      this.store.db
        .prepare(
          `SELECT message_rowid AS id FROM media_messages WHERE state='queued' AND (next_at<=?1 OR next_at>?1+${DAY}) AND message_rowid>?2 ORDER BY attempts, ${order} LIMIT ?3`,
        )
        .all(this.io.now(), after, DOWNLOADS + 1)
        .map((row) => Number(row.id))
        .find((id) => !this.running.has(id));
    const begin = (id: number, place: 'recent' | 'expiring') => {
      this.running.set(id, place);
      const work = this.fetch(id)
        .catch(() => {
          this.diskTrouble();
          return MINUTE;
        })
        .then((delay) => {
          this.running.delete(id);
          this.work.delete(work);
          this.wake(delay);
        });
      this.work.add(work);
    };
    const taken = (place: string) =>
      [...this.running.values()].filter((value) => value === place).length;
    while (taken('recent') < RECENT_DOWNLOADS) {
      const id = due(before, 'message_rowid DESC');
      if (id === undefined) break;
      begin(id, 'recent');
    }
    if (taken('expiring') < DOWNLOADS - RECENT_DOWNLOADS) {
      const id = due(0, 'expires_at IS NULL, expires_at, message_rowid');
      if (id !== undefined) begin(id, 'expiring');
    }
  }

  /** Downloads one file and records how it went; how long until the next turn. */
  private async fetch(rowid: number): Promise<number> {
    const { signal } = this.stop;
    let found = this.examine(rowid);
    if (!found) return 0;
    if (typeof this.row(rowid)?.sha256 === 'string') {
      const file = await this.stored(found);
      file?.source.destroy();
      if (this.closed || file || signal.aborted) return 0;
      found = this.examine(rowid, false);
      if (!found) return 0;
    }
    const wanted = found;
    try {
      const stream = await MediaStream.open(wanted.message, {
        data: { mimetype: null, bytes: null },
        cancel: signal,
        keep: (chunks) => this.keep(wanted, chunks),
      });
      // Reading it to the end is what keeps it.
      const chunks = stream.chunks();
      while (!(await chunks.next()).done && !this.paused);
      await chunks.return();
    } catch (error) {
      if (signal.aborted || !this.ready()) return 0;
      this.failed(rowid, wanted.media, error);
      return 0;
    }
    this.trouble = NO_TROUBLE;
    if (this.closed || signal.aborted) return 0;
    // The disk refused it, or the content was not what the message declared.
    if (this.paused) {
      const row = this.row(rowid);
      // It can be this file's folder alone, so it waits its turn like any failure.
      if (this.paused === 'storage-error' && row?.state === 'queued')
        this.set(rowid, 'queued', this.later(Number(row.attempts) + 1));
      return MINUTE;
    }
    this.failed(rowid, wanted.media, undefined);
    return 0;
  }

  private failed(rowid: number, wanted: Media, error: unknown): void {
    const status = httpStatus(error);
    const reason = (error as { details?: { reason?: string } } | undefined)
      ?.details?.reason;
    const gone = reason === 'media-expired';
    const large = reason === 'media-too-large';
    // 400 is the SDK's own word for a file whose content does not match its key.
    const bad = error === undefined || status === 400;
    if (gone || large || bad) this.trouble = NO_TROUBLE;
    else this.rest(status === 429);
    const row = this.row(rowid);
    // Meanwhile a download someone asked for may have kept it.
    if (!row || row.state === 'stored') return;
    // Or the message changed, and this says nothing about what it has now.
    if (!this.unchanged(rowid, wanted, true)) this.set(rowid, 'new');
    else if (gone) this.set(rowid, 'expired', { status });
    else if (large) this.set(rowid, 'too-large');
    else {
      const badContent = Number(row.bad_content) + Number(bad);
      const attempts = Number(row.attempts) + 1;
      const given = badContent >= MAX_BAD_CONTENT || attempts >= MAX_ATTEMPTS;
      this.set(rowid, given ? 'failed' : 'queued', {
        ...this.later(attempts),
        badContent,
        status,
      });
    }
  }

  private later(attempts: number) {
    return {
      attempts,
      nextAt: this.io.now() + (RETRIES[attempts - 1] ?? DAY),
    };
  }

  /** Whether the message still has the file, and optionally the link, that were downloaded. */
  private unchanged(rowid: number, media: Media, link = false): boolean {
    const now = this.find(rowid)?.media;
    return (
      now !== undefined &&
      hex(now.mediaKey) === hex(media.mediaKey) &&
      declaredHash(now) === declaredHash(media) &&
      (!link || now.directPath === media.directPath)
    );
  }

  /** When everything fails, or WhatsApp says it is too much, the whole queue waits. */
  private rest(tooMuch: boolean): void {
    const { rests, rest } = this.trouble;
    const failures = this.trouble.failures + 1;
    if ((!tooMuch && failures < TROUBLE) || this.left(rest) > 0) {
      this.trouble = { failures, rests, rest };
      return;
    }
    // Without WhatsApp's word for it, a few bad files must not hold the others for long.
    const longest = tooMuch ? RETRIES.length - 1 : 1;
    this.trouble = {
      failures,
      rests: rests + 1,
      rest: this.pause(RETRIES[Math.min(rests, longest)]!),
    };
  }

  private set(
    rowid: number,
    state: MediaState,
    values: {
      sha256?: string;
      expiresAt?: number | null;
      nextAt?: number;
      attempts?: number;
      badContent?: number;
      status?: number | undefined;
    } = {},
  ): void {
    this.store.db
      .prepare(
        `INSERT INTO media_messages(message_rowid,state,sha256,expires_at,next_at,attempts,http_status,changed_at,bad_content)
          VALUES (?1,?2,?3,?4,COALESCE(?5,0),COALESCE(?6,0),?7,?8,COALESCE(?9,0))
          ON CONFLICT(message_rowid) DO UPDATE SET state=?2,sha256=COALESCE(?3,sha256),expires_at=COALESCE(?4,expires_at),
          next_at=COALESCE(?5,next_at),attempts=COALESCE(?6,attempts),http_status=?7,changed_at=?8,
          bad_content=COALESCE(?9,bad_content)`,
      )
      .run(
        rowid,
        state,
        values.sha256 ?? null,
        values.expiresAt ?? null,
        values.nextAt ?? null,
        values.attempts ?? null,
        values.status ?? null,
        this.io.now(),
        values.badContent ?? null,
      );
  }

  private row(rowid: number) {
    return this.store.db
      .prepare('SELECT * FROM media_messages WHERE message_rowid=?')
      .get(rowid);
  }

  private states(): Map<string, number> {
    return new Map(
      this.store.db
        .prepare(
          'SELECT state, count(*) AS count FROM media_messages GROUP BY state',
        )
        .all()
        .map((row) => [String(row.state), Number(row.count)]),
    );
  }
}
