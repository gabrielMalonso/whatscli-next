import type { WAMessage } from 'baileys';
import { chatKind } from './identity.js';
import type { MediaLibrary } from './media-library.js';
import { MAX_FILE_BYTES, mediaContent, MediaStream } from './media.js';
import { byteCount, isViewOnce, messageParticipant } from './output.js';
import { decodeMessage } from './store-codec.js';
import type { Store } from './store.js';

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
/** About a month, as long as WhatsApp's links last. */
const MAX_ATTEMPTS = 34;
/** Each slice of local work holds the runtime for a few milliseconds only. */
const FILL_ROWS = 2000;
const CHECK_FILES = 200;
const EXAMINE_ROWS = 25;

/**
 * `new`: noted by the database trigger, not looked at yet. `none`: nothing to keep (a quote,
 * a status, a channel, view-once or deleted). The others are what the names say.
 */
type MediaState =
  'new' | 'none' | 'queued' | 'stored' | 'expired' | 'too-large' | 'failed';

export type KeeperIO = {
  now(): number;
  schedule(callback: () => void, delay: number): () => void;
  freeBytes(): number;
};

type Filled = { done: number; last: number };
type Media = ReturnType<typeof mediaContent>;
type Found = { message: WAMessage; media: Media };

/** Protobuf JSON keeps bytes as base64 text; the SDK's own objects keep them as bytes. */
function hex(value: unknown): string | undefined {
  const bytes =
    typeof value === 'string'
      ? Buffer.from(value, 'base64')
      : value instanceof Uint8Array
        ? Buffer.from(value)
        : undefined;
  return bytes?.length === 32 ? bytes.toString('hex') : undefined;
}

const declaredHash = (media: Media): string | undefined =>
  hex(media.fileSha256);

/** Until when WhatsApp's link says it is good (`oe`), unless it makes no sense. */
export function linkExpiry(media: Media, sentAt: number): number | null {
  const link = [media.url, media.directPath].find((value) =>
    value?.includes('oe='),
  );
  const value = link && /[?&]oe=([0-9a-f]{8})(?:&|$)/i.exec(link)?.[1];
  if (!value) return null;
  const at = parseInt(value, 16) * 1000;
  return at > sentAt && at < sentAt + 366 * DAY ? at : null;
}

/** The HTTP status anywhere in a failure's causes. */
function httpStatus(error: unknown): number | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const status = Number(
      (cause as { output?: { statusCode?: unknown } }).output?.statusCode,
    );
    if (Number.isSafeInteger(status)) return status;
  }
  return undefined;
}

/**
 * Keeps the account's media before WhatsApp loses them: downloads each once, stores it in the
 * library and remembers in the database which message has which file. A trigger notes new media
 * in the transaction that stores their message, so nothing here runs while receiving. It never
 * asks the phone, and never deletes a kept file.
 */
export class MediaKeeper {
  private readonly running = new Map<number, 'recent' | 'expiring'>();
  private readonly work = new Set<Promise<void>>();
  private stop = new AbortController();
  private closed = false;
  private started = false;
  private paused: 'low-disk' | 'storage-error' | null = null;
  private timer: { at: number; cancel: () => void } | undefined;
  /** The last file compared with the disk at this start; undefined when all were. */
  private checked: string | undefined = '';

  constructor(
    private readonly store: Store,
    private readonly library: MediaLibrary,
    private readonly io: KeeperIO,
    /** Connected, and done with what waited while offline. */
    private readonly ready: () => boolean,
  ) {}

  private get keeping(): boolean {
    return this.started && this.store.get('media', 'off') !== true;
  }

  start(): void {
    this.started = true;
    try {
      this.library.clean();
    } catch {
      // The runtime starts all the same; keeping the next file reports the trouble.
    }
    this.wake();
  }

  /** Cheap enough to call after every event. */
  wake(delay = 500): void {
    if (!this.started || this.closed) return;
    const at = this.io.now() + delay;
    if (this.timer && this.timer.at <= at) return;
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
    if (!on) {
      this.stop.abort();
      this.stop = new AbortController();
    }
    this.wake(0);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.timer?.cancel();
    this.stop.abort();
    await Promise.all(this.work);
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
      freeBytes: this.io.freeBytes(),
    };
  }

  /** The kept file of a message, checked; one that is missing or damaged is queued again. */
  async stored({ message, media }: Found) {
    const rowid = this.rowid(message);
    const row = rowid === undefined ? undefined : this.row(rowid);
    if (rowid === undefined || row?.state !== 'stored') return undefined;
    const sha256 = String(row.sha256);
    // An edit can bring another file.
    const same = (declaredHash(media) ?? sha256) === sha256;
    const file = same ? await this.library.read(sha256) : undefined;
    if (!file && !this.closed) {
      if (same) this.lost(sha256);
      else this.set(rowid, 'new');
      this.wake();
    }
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
    const rowid = this.wanted(message) ? this.rowid(message) : undefined;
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
      const file = await this.local(async () =>
        copy?.publish(declaredHash(media)),
      );
      if (file && !this.closed)
        this.store.transaction(() => {
          this.store.db
            .prepare('INSERT OR REPLACE INTO media_files VALUES (?,?,?)')
            .run(file.sha256, file.bytes, this.io.now());
          this.set(rowid!, 'stored', { sha256: file.sha256 });
        });
    } finally {
      await drop();
    }
  }

  /** Runs disk work; a failure pauses the keeping instead of failing the caller. */
  private async local<T>(work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch {
      this.paused = 'storage-error';
      return undefined;
    }
  }

  private roomy(): boolean {
    const free = this.io.freeBytes();
    const least =
      this.paused === 'low-disk' ? RESUME_FREE_BYTES : MIN_FREE_BYTES;
    this.paused = free < least ? 'low-disk' : null;
    return this.paused === null;
  }

  /** One slice of local work, then the downloads that have a place. */
  private turn(): void {
    if (this.closed) return;
    try {
      if (this.fill() || this.checkFiles() || this.examineNew()) {
        this.wake(1);
        return;
      }
      if (!this.keeping || !this.ready()) return;
      if (!this.roomy()) {
        this.wake(MINUTE);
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
      this.paused = 'storage-error';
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
    for (const row of rows)
      if (!this.library.has(String(row.sha256), Number(row.bytes)))
        this.lost(String(row.sha256));
    this.checked =
      rows.length < CHECK_FILES ? undefined : String(rows.at(-1)!.sha256);
    return true;
  }

  private lost(sha256: string): void {
    this.store.transaction(() => {
      this.store.db
        .prepare('DELETE FROM media_files WHERE sha256=?')
        .run(sha256);
      this.store.db
        .prepare(
          "UPDATE media_messages SET state='new',sha256=NULL,attempts=0,next_at=0 WHERE sha256=?",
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
        for (const row of rows) this.examine(Number(row.id));
      });
    return rows.length > 0;
  }

  /** Decides what a message's media needs now; returned only when it can be downloaded. */
  private examine(rowid: number): Found | undefined {
    const found = this.find(rowid);
    if (!found) {
      this.set(rowid, 'none');
      return undefined;
    }
    const { message, media } = found;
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
    if (expiresAt !== null && expiresAt <= this.io.now()) {
      this.set(rowid, 'expired', { expiresAt });
      return undefined;
    }
    const nextAt = Number(this.row(rowid)?.next_at ?? 0);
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
    const stored = decodeMessage(String(row.json));
    const { remoteJid, id, fromMe } = stored.key;
    if (!remoteJid || !id || !this.wanted(stored)) return undefined;
    const participant = messageParticipant(stored);
    try {
      // Also refuses what was deleted.
      const message = this.store.mediaMessage({
        jid: remoteJid,
        id,
        fromMe: fromMe === true,
        ...(participant && !fromMe ? { participant } : {}),
      });
      return { message, media: mediaContent(message) };
    } catch {
      return undefined;
    }
  }

  private wanted(message: WAMessage): boolean {
    return (
      ['direct', 'group'].includes(chatKind(message.key.remoteJid ?? '')) &&
      !isViewOnce(message.message)
    );
  }

  private launch(): void {
    const before = this.store.get<Filled>('media', 'filled')?.last ?? 0;
    const due = (after: number, order: string) =>
      this.store.db
        .prepare(
          `SELECT message_rowid AS id FROM media_messages WHERE state='queued' AND next_at<=? AND message_rowid>? ORDER BY ${order} LIMIT ?`,
        )
        .all(this.io.now(), after, DOWNLOADS + 1)
        .map((row) => Number(row.id))
        .find((id) => !this.running.has(id));
    const begin = (id: number, place: 'recent' | 'expiring') => {
      this.running.set(id, place);
      const work = this.fetch(id)
        .catch(() => {
          this.paused = 'storage-error';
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
    const found = this.examine(rowid);
    if (!found) return 0;
    const { signal } = this.stop;
    try {
      const stream = await MediaStream.open(found.message, {
        data: { mimetype: null, bytes: null },
        cancel: signal,
        keep: (chunks) => this.keep(found, chunks),
      });
      // Reading it to the end is what keeps it.
      const chunks = stream.chunks();
      while (!(await chunks.next()).done && !this.paused);
      await chunks.return();
    } catch (error) {
      if (signal.aborted || !this.ready()) return 0;
      this.failed(rowid, error);
      return 0;
    }
    if (this.closed || this.row(rowid)?.state === 'stored') return 0;
    if (signal.aborted) return 0;
    // The disk refused it, or the content was not what the message declared.
    if (this.paused) return MINUTE;
    this.failed(rowid, undefined);
    return 0;
  }

  private failed(rowid: number, error: unknown): void {
    const status = httpStatus(error);
    const details = (error as { details?: { reason?: string } } | undefined)
      ?.details;
    if (details?.reason === 'media-expired') {
      this.set(rowid, 'expired', { status });
      return;
    }
    if (details?.reason === 'media-too-large') {
      this.set(rowid, 'too-large');
      return;
    }
    const attempts = Number(this.row(rowid)?.attempts ?? 0) + 1;
    this.set(rowid, attempts >= MAX_ATTEMPTS ? 'failed' : 'queued', {
      attempts,
      nextAt: this.io.now() + (RETRIES[attempts - 1] ?? DAY),
      status,
    });
  }

  private set(
    rowid: number,
    state: MediaState,
    values: {
      sha256?: string;
      expiresAt?: number | null;
      nextAt?: number;
      attempts?: number;
      status?: number | undefined;
    } = {},
  ): void {
    this.store.db
      .prepare(
        `INSERT INTO media_messages(message_rowid,state,sha256,expires_at,next_at,attempts,http_status,changed_at)
          VALUES (?1,?2,?3,?4,COALESCE(?5,0),COALESCE(?6,0),?7,?8)
          ON CONFLICT(message_rowid) DO UPDATE SET state=?2,sha256=?3,expires_at=COALESCE(?4,expires_at),
          next_at=COALESCE(?5,next_at),attempts=COALESCE(?6,attempts),http_status=?7,changed_at=?8`,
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
      );
  }

  private row(rowid: number) {
    return this.store.db
      .prepare('SELECT * FROM media_messages WHERE message_rowid=?')
      .get(rowid);
  }

  private rowid(message: WAMessage): number | undefined {
    const row = this.store.messageRow(message.key);
    return row && Number(row.rowid);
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
