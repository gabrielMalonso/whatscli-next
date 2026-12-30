import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { WASocket } from 'baileys';
import { chatKind } from './identity.js';
import type { KeeperIO } from './media-keeper.js';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';
import {
  createPrivateFile,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';
import type { Store } from './store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/**
 * WhatsApp publishes no limit, so these stay near what a person does by looking at a list: the
 * dozen or so chats of a screen come in seconds, and scrolling on does not ask any faster.
 */
const GAP_MS = 1000;
const PER_MINUTE = 20;
/** Two screens or so. What was asked for before that has scrolled away. */
const MAX_QUEUE = 100;
/** WhatsApp says when a picture changes, so these are only for a notice that was lost. */
const KEPT_FOR = 7 * DAY;
/** Nothing tells that a person began to show the picture to this account. */
const NONE_FOR = 3 * DAY;
/** One person's failure waits; this many in a row, or HTTP 429, make every question wait. */
const RETRY_MS = 10 * MINUTE;
const TROUBLE = 3;
const RESTS = [MINUTE, 10 * MINUTE];
const REFUSED_RESTS = [10 * MINUTE, HOUR, 6 * HOUR];
/** For WhatsApp's answer, and for that and the file together. */
const ANSWER_MS = 20_000;
const TOTAL_MS = 40_000;
/** The small picture is a few KB. With 50 in an answer, this stays far below its 8 MiB. */
const MAX_BYTES = 64 * 1024;
/** Pictures are tiny, but the messages need what is left of a full disk. */
const MIN_FREE_BYTES = 1024 ** 3;

type Paused = 'offline' | 'low-disk' | 'storage-error' | 'resting';
type Picture = { jid: string } & (
  | {
      state: 'kept';
      at: number;
      mimetype: 'image/jpeg';
      /** In base64. */
      data: string;
      /** WhatsApp said that there is another one now. */
      outdated?: true;
      pending?: true;
    }
  /** The person or group has none, or does not show it to this account. */
  | { state: 'none'; at: number; pending?: true }
  | { state: 'unknown'; pending?: true; reason?: 'not-observed' }
);
type Row = { sha256: string | null; at: number; changed: boolean };
type Source = {
  /** Connected, and done with what waited while offline. */
  ready(): boolean;
  connected(): Pick<WASocket, 'profilePictureUrl'>;
  /** The linked account, which has a picture too. */
  me(): Account;
};

class DownloadError extends Error {
  constructor(readonly status: number) {
    super('Picture not downloaded');
  }
}

/** The code in WhatsApp's own refusal. A timeout or a closed connection has none. */
const refusal = (error: unknown): number | undefined => {
  const data = (error as { data?: unknown } | null)?.data;
  return typeof data === 'number' ? data : undefined;
};

/**
 * The small profile pictures of people and groups. WhatsApp is asked only for those a client
 * asks for, one at a time and slowly, and a copy stays in `profile-pictures/` of the data
 * directory. The copy is a cache: trouble with it never reaches messages or the connection.
 */
export class ProfilePictures {
  private readonly root: string;
  /** What comes next is first. */
  private queue: string[] = [];
  private current: { jid: string; overtaken: boolean } | undefined;
  private work: Promise<void> = Promise.resolve();
  private cancelTimer: (() => void) | undefined;
  private readonly ending = new AbortController();
  /** When WhatsApp was asked, in the last minute. */
  private asked: number[] = [];
  /** Until when a person whose picture failed is not asked for again. */
  private readonly retries = new Map<string, number>();
  private trouble = { failures: 0, rests: 0 };
  private rest: { paused: Paused; until: number; length: number } | undefined;
  /** Members and authors that a client saw, and confirmed numbers: they may have no chat nor contact here. */
  private readonly met = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly source: Source,
    private readonly io: KeeperIO,
  ) {
    this.root = join(store.directory, 'profile-pictures');
  }

  /** Removes the files that no row names: an interrupted write or deletion. */
  clean(): boolean {
    let clean = true;
    try {
      for (const name of readdirSync(this.root))
        if (/^([0-9a-f]{64}|[0-9a-f]{32})$/.test(name) && !this.named(name))
          clean = this.unlink(name) && clean;
    } catch (error) {
      return isMissing(error);
    }
    return clean;
  }

  /** Who a client was just told of: members, authors, and a number that WhatsApp confirmed. */
  meet(jids: readonly (string | null | undefined)[]): void {
    for (const jid of jids) if (jid) this.met.add(jid);
  }

  /** What is here now. What is not, or is too old, is asked of WhatsApp for a later call. */
  ask(jids: readonly string[]) {
    const stop = this.stopped();
    const wanted: string[] = [];
    /** Both JIDs of who is wanted: a person is asked for once. */
    const covered = new Set<string>();
    const pictures = [...new Set(jids)].map((jid): Picture => {
      const halves = this.halves(jid);
      const row = this.row(halves);
      const data = row?.sha256 ? this.read(row.sha256) : undefined;
      const coming =
        halves.includes(this.current?.jid ?? '') ||
        halves.some((half) => covered.has(half));
      const known = this.observed(halves);
      if (!coming && !stop && known && this.due(row, data, halves)) {
        wanted.push(jid);
        for (const half of halves) covered.add(half);
      }
      const pending =
        coming || covered.has(jid) ? { pending: true as const } : {};
      if (row && data)
        return {
          jid,
          state: 'kept',
          at: row.at,
          mimetype: 'image/jpeg',
          data: data.toString('base64'),
          ...(row.changed ? { outdated: true as const } : {}),
          ...pending,
        };
      if (row?.sha256 === null)
        return { jid, state: 'none', at: row.at, ...pending };
      return {
        jid,
        state: 'unknown',
        ...pending,
        ...(known ? {} : { reason: 'not-observed' as const }),
      };
    });
    this.queue = [
      ...wanted,
      ...this.queue.filter((jid) => !covered.has(jid)),
    ].slice(0, MAX_QUEUE);
    this.next();
    return { pictures, ...(stop ?? { paused: null }) };
  }

  /** WhatsApp said that a picture changed or was taken off. It is not brought until asked for. */
  notice({ id: jid, imgUrl }: { id?: string; imgUrl?: string | null }): void {
    if (!jid || (imgUrl !== 'changed' && imgUrl !== 'removed')) return;
    // WhatsApp can name a contact by a hash instead, which says nothing here.
    if (!['direct', 'group'].includes(chatKind(jid))) return;
    const halves = this.halves(jid);
    // The one on its way may be from before.
    if (this.current && halves.includes(this.current.jid))
      this.current.overtaken = true;
    for (const half of halves) this.retries.delete(half);
    if (imgUrl === 'removed') this.save(jid, null);
    else {
      // An older picture goes first, while the later "none" still tells that it is older.
      this.row(halves);
      for (const half of halves) {
        this.run(
          'DELETE FROM profile_pictures WHERE jid=? AND sha256 IS NULL',
          half,
        );
        this.run('UPDATE profile_pictures SET changed=1 WHERE jid=?', half);
      }
    }
  }

  /** Every copy, and what is known of who has none. Says how many, and whether all are gone. */
  deleteAll(): { deleted: number; complete: boolean } {
    this.queue = [];
    if (this.current) this.current.overtaken = true;
    const deleted = Number(
      this.store.db
        .prepare(
          'SELECT count(*) AS count FROM profile_pictures WHERE sha256 IS NOT NULL',
        )
        .get()!.count,
    );
    this.run('DELETE FROM profile_pictures');
    return { deleted, complete: this.clean() };
  }

  async close(): Promise<void> {
    this.queue = [];
    this.cancelTimer?.();
    this.ending.abort();
    await this.work;
  }

  /** Why nothing can be asked now, if so. */
  private stopped(): { paused: Paused; retryAt?: number } | undefined {
    if (this.ending.signal.aborted || !this.source.ready())
      return { paused: 'offline' };
    if (this.rest) {
      const { paused, until, length } = this.rest;
      const left = until - this.io.now();
      // More than its length: the clock was set back.
      if (left > 0 && left <= length) return { paused, retryAt: until };
      this.rest = undefined;
    }
    try {
      return this.io.freeBytes() < MIN_FREE_BYTES
        ? { paused: 'low-disk' }
        : undefined;
    } catch {
      return { paused: 'storage-error' };
    }
  }

  private due(
    row: Row | undefined,
    data: Buffer | undefined,
    halves: string[],
  ): boolean {
    const now = this.io.now();
    if (halves.some((half) => (this.retries.get(half) ?? 0) > now))
      return false;
    if (!row || row.changed || (row.sha256 && !data)) return true;
    const age = now - row.at;
    return age < 0 || age >= (row.sha256 ? KEPT_FOR : NONE_FOR);
  }

  /** Both JIDs of a proven person, or of the account, whose credentials name them. */
  private halves(jid: string): string[] {
    const own = ownJids(this.source.me());
    return own.length > 1 && own.includes(jid) ? own : this.store.halves(jid);
  }

  /** Never a way to look strangers up: only the account itself, who it has seen, and who `meet` had. */
  private observed(halves: string[]): boolean {
    const own = ownJids(this.source.me());
    return halves.some(
      (jid) =>
        own.includes(jid) ||
        this.met.has(jid) ||
        this.store.db
          .prepare(
            `SELECT 1 WHERE EXISTS (SELECT 1 FROM chats WHERE jid=?1)
              OR EXISTS (SELECT 1 FROM messages WHERE jid=?1)
              OR EXISTS (SELECT 1 FROM values_store WHERE category='contact' AND id=?1)
              OR EXISTS (SELECT 1 FROM identity_mappings WHERE pn=?1 OR lid=?1)`,
          )
          .get(jid) !== undefined,
    );
  }

  /** Asks for the next one, now or when its turn comes. */
  private next(): void {
    if (this.current || this.cancelTimer || !this.queue.length) return;
    // Whoever still wants them asks again, and hears why.
    if (this.stopped()) {
      this.queue = [];
      return;
    }
    const now = this.io.now();
    this.asked = this.asked.filter((at) => at <= now && at > now - MINUTE);
    const wait = Math.max(
      (this.asked.at(-1) ?? 0) + GAP_MS - now,
      this.asked.length < PER_MINUTE ? 0 : this.asked[0]! + MINUTE - now,
    );
    if (wait > 0) {
      this.cancelTimer = this.io.schedule(() => {
        this.cancelTimer = undefined;
        this.next();
      }, wait);
      return;
    }
    this.asked.push(now);
    const job = { jid: this.queue.shift()!, overtaken: false };
    this.current = job;
    this.work = this.bring(job).then(() => {
      this.current = undefined;
      this.next();
    });
  }

  private async bring(job: { jid: string; overtaken: boolean }) {
    let picture: Buffer | null;
    try {
      picture = await this.fetch(job.jid);
    } catch (error) {
      // A connection that ended says nothing about the person.
      if (this.source.ready()) this.failed(job.jid, error);
      return;
    }
    this.trouble = { failures: 0, rests: 0 };
    if (job.overtaken || this.ending.signal.aborted) return;
    try {
      this.save(job.jid, picture);
    } catch {
      this.pause('storage-error', MINUTE);
    }
  }

  /** The picture, or null when there is none for this account to see. */
  private async fetch(jid: string): Promise<Buffer | null> {
    const signal = AbortSignal.any([
      this.ending.signal,
      AbortSignal.timeout(TOTAL_MS),
    ]);
    const ended = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      }),
    );
    ended.catch(() => {});
    let url: string | undefined;
    try {
      // The SDK leaves the privacy token out of the account's own, which would never be answered.
      const answer = this.source
        .connected()
        .profilePictureUrl(jid, 'preview', ANSWER_MS);
      url = await Promise.race([answer, ended]);
    } catch (error) {
      // Not shown to this account, not in the group any more, or none.
      if ([401, 403, 404].includes(refusal(error) ?? 0)) return null;
      throw error;
    }
    return url ? await Promise.race([this.download(url, signal), ended]) : null;
  }

  private async download(link: string, signal: AbortSignal): Promise<Buffer> {
    const url = new URL(link);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.whatsapp.net'))
      throw new Error('Unexpected picture address');
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new DownloadError(response.status);
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) throw new Error('Picture too large');
      chunks.push(chunk);
    }
    const picture = Buffer.concat(chunks);
    if (picture.readUIntBE(0, 3) !== 0xffd8ff) throw new Error('Not a JPEG');
    return picture;
  }

  private failed(jid: string, error: unknown): void {
    const now = this.io.now();
    for (const [one, until] of this.retries)
      if (until <= now) this.retries.delete(one);
    this.retries.set(jid, now + RETRY_MS);
    const refused =
      refusal(error) === 429 ||
      (error instanceof DownloadError && error.status === 429);
    this.trouble.failures++;
    if (!refused && this.trouble.failures < TROUBLE) return;
    const rests = refused ? REFUSED_RESTS : RESTS;
    this.pause(
      'resting',
      rests[Math.min(this.trouble.rests++, rests.length - 1)]!,
    );
  }

  private pause(paused: Paused, length: number): void {
    this.rest = { paused, until: this.io.now() + length, length };
  }

  /**
   * The last answer about either JID of a person. An older one, from before both were known to
   * be of the same person, goes: its picture may have been taken off since.
   */
  private row(halves: string[]): Row | undefined {
    const [last, ...older] = halves
      .flatMap((jid) => {
        const row = this.store.db
          .prepare('SELECT * FROM profile_pictures WHERE jid=?')
          .get(jid);
        return row
          ? [
              {
                jid,
                sha256: row.sha256 === null ? null : String(row.sha256),
                at: Number(row.observed_at),
                changed: Boolean(row.changed),
              },
            ]
          : [];
      })
      .sort((a, b) => b.at - a.at);
    for (const { jid, sha256 } of older) {
      try {
        this.run('DELETE FROM profile_pictures WHERE jid=?', jid);
        if (sha256 && !this.named(sha256)) this.unlink(sha256);
      } catch {
        // A full disk, for one: the last answer still serves, and this goes another time.
      }
    }
    return last;
  }

  /** Replaces what is known under both JIDs, and stays under the one WhatsApp was asked for. */
  private save(jid: string, picture: Buffer | null): void {
    const sha256 = picture && this.write(picture);
    const old: string[] = [];
    this.store.transaction(() => {
      for (const half of this.halves(jid)) {
        const row = this.row([half]);
        if (row?.sha256) old.push(row.sha256);
        this.run('DELETE FROM profile_pictures WHERE jid=?', half);
      }
      this.run(
        'INSERT INTO profile_pictures(jid,sha256,observed_at) VALUES (?,?,?)',
        jid,
        sha256,
        this.io.now(),
      );
    });
    for (const name of old) if (!this.named(name)) this.unlink(name);
  }

  private run(sql: string, ...values: (string | number | null)[]): void {
    this.store.db.prepare(sql).run(...values);
  }

  /** Whether a row still has this file: two people can have the same picture. */
  private named(sha256: string): boolean {
    return (
      this.store.db
        .prepare('SELECT 1 FROM profile_pictures WHERE sha256=? LIMIT 1')
        .get(sha256) !== undefined
    );
  }

  private write(picture: Buffer): string {
    ensurePrivateDirectory(this.root);
    const sha256 = createHash('sha256').update(picture).digest('hex');
    const name = randomBytes(16).toString('hex');
    const file = createPrivateFile(join(this.root, name));
    try {
      writeFileSync(file, picture);
    } finally {
      closeSync(file);
    }
    renameSync(join(this.root, name), join(this.root, sha256));
    return sha256;
  }

  /** The copy, unless it is missing or damaged. */
  private read(sha256: string): Buffer | undefined {
    try {
      const file = openSync(
        join(this.root, sha256),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const picture = readFileSync(file);
        const found = createHash('sha256').update(picture).digest('hex');
        return found === sha256 ? picture : undefined;
      } finally {
        closeSync(file);
      }
    } catch {
      return undefined;
    }
  }

  /** What stays is removed at the next start. */
  private unlink(name: string): boolean {
    try {
      unlinkSync(join(this.root, name));
      return true;
    } catch {
      return false;
    }
  }
}
