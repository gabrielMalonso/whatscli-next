import type { WAMessage, WASocket } from 'baileys';
import { readingFailure } from './app-state-read.js';
import type { FavoriteSticker } from './app-state.js';
import {
  closedHash,
  favoriteName,
  FILE,
  filesOf,
  KEPT,
  noteFile,
  READY,
  WANTED,
} from './favorite-file.js';
import { readFavorites } from './favorite-read.js';
import type { KeeperIO, MediaKeeper } from './media-keeper.js';
import { httpStatus, sha256Of } from './media-facts.js';
import type { MediaLibrary } from './media-library.js';
import { MediaStream } from './media.js';
import { labelOf } from './sent-stickers.js';
import type { ListedSticker } from './sent-stickers.js';
import { StickerLinks } from './sticker-links.js';
import { moves, STICKER_MIME } from './sticker.js';
import { soundMessage } from './sticker-sound.js';
import { noteSound, soundView } from './sticker-sounds.js';
import type { StickerSounds } from './sticker-sounds.js';
import type { Store } from './store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** After each failure of one file. Then it is given up. */
const RETRIES = [MINUTE, 10 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR];
/** After a reading that failed, for a request that comes sooner. */
const RESTS = [MINUTE, 10 * MINUTE, HOUR];
/** This many failed downloads in a row, or HTTP 429, make all of them wait. */
const TROUBLE = 3;
const PAUSE_MS = 10 * MINUTE;
/** How long a send waits to know whether its sticker has a sound. */
const LEARN_MS = 10_000;

/**
 * `queued`: its file is wanted. `stored`: it was kept. `unavailable`: no known link gives it,
 * and the phone may still be asked (`sticker-links.ts`). `unsupported`: it cannot be drawn or sent here. `deleted`: `media delete-all` took it, or
 * came before its file did.
 */
type State = 'queued' | 'stored' | 'unavailable' | 'unsupported' | 'deleted';
type Link = FavoriteSticker['link'];
type Writes = Pick<Store, 'db' | 'event'>;
/** The last whole reading. One of an older build did not look at the sounds. */
type Read = { version: number; at: number; sounds?: true };
/** What came of a download; `stop` when no other should be tried now. */
type Loaded =
  { file: Buffer } | { failed: 'gone' | 'too-large' | 'other'; stop: boolean };

/** The picture alone: a reading that only adds the sound changes nothing of it. */
const picture = (link: string) => `json_remove(${link},'$.sound','$.record')`;
const SAME = `${picture('link')}=${picture('?5')}`;
/** Its file is looked for from the start. One that was deleted waits for a person to add it again. */
const ANEW = `(favorite=0 AND ?2=1) OR (NOT ${SAME} AND state<>'deleted')`;
const NOT_TOLD = `json_type(link,'$.sound') IS NULL`;

const changed = (store: Writes, more: object = {}) =>
  store.event('stickers', { list: 'favorites', ...more });

/** WhatsApp has some without a link: a message or the phone may have one. */
const firstState = ({ other, mimetype }: Link): State =>
  other || mimetype !== STICKER_MIME ? 'unsupported' : 'queued';

/**
 * Keeps what the app state says of each sticker. WhatsApp's own order decides, so what a
 * reading finds never undoes a later change. Runs inside the caller's transaction.
 */
export function noteFavorites(
  store: Writes,
  stickers: FavoriteSticker[],
  version: number,
  more?: object,
): void {
  const note = store.db.prepare(
    `INSERT INTO favorite_stickers(sha256,favorite,version,changed_at,link,state) VALUES (?1,?2,?3,?4,?5,?6)
      ON CONFLICT(sha256) DO UPDATE SET favorite=?2,version=?3,changed_at=?4,
        state=CASE WHEN ${ANEW} THEN ?6 ELSE state END,
        attempts=CASE WHEN ${ANEW} THEN 0 ELSE attempts END,
        next_at=CASE WHEN ${ANEW} THEN 0 ELSE next_at END,
        link=CASE WHEN json_type(?5,'$.sound') IS NULL AND ${SAME} THEN link ELSE ?5 END
      WHERE version<=?3`,
  );
  for (const { sha256, favorite, time, link } of stickers)
    note.run(
      sha256,
      Number(favorite),
      version,
      time,
      JSON.stringify(link),
      firstState(link),
    );
  if (stickers.length || more) changed(store, more);
}

type Source = {
  /** Connected, and done with what waited while offline. */
  ready(): boolean;
  connected(): Pick<
    WASocket,
    'query' | 'getMediaHost' | 'sendPeerDataOperationMessage'
  >;
};

/**
 * The favorite stickers of the account. Its app state tells of each change, and the ones from
 * before are read once, when a client first asks for them. `sticker-favorite.ts` changes one.
 */
export class FavoriteStickers {
  private readonly ending = new AbortController();
  private reading: Promise<void> | undefined;
  private rest = { failures: 0, until: 0 };
  /** Downloads that failed in a row, and until when none is tried. */
  private failures = 0;
  private pause = 0;
  /** The files on their way, one at a time. */
  private bringing: Promise<void> | undefined;
  private timer: { at: number; cancel: () => void } | undefined;
  private readonly links: StickerLinks;

  constructor(
    private readonly store: Store,
    private readonly keeper: MediaKeeper,
    private readonly library: MediaLibrary,
    private readonly source: Source,
    private readonly io: KeeperIO,
    private readonly sounds: StickerSounds,
  ) {
    this.links = new StickerLinks(
      store,
      io.now,
      () => source.connected(),
      this.ending.signal,
      (more) => {
        changed(store, more);
        this.wake(0);
      },
    );
  }

  /** What the phone said of the stickers it was asked for. */
  answered(message: WAMessage): void {
    this.links.answered(message);
  }

  /** Also begins the first reading, whose end a `stickers` event tells. */
  list(limit: number) {
    if (!this.known) this.begin();
    this.learnSounds();
    this.wake(0);
    const { known } = this;
    const total = this.count('favorite=1');
    const coming = this.count(WANTED) + this.links.coming();
    const rows = this.store.db
      .prepare(
        `SELECT sha256,animated,(SELECT bytes FROM media_files WHERE sha256=${FILE}) AS bytes
          FROM favorite_stickers WHERE ${READY} ORDER BY changed_at DESC, version DESC, sha256 LIMIT ?`,
      )
      .all(limit);
    const ready = this.count(READY);
    const sound = this.sounds.lookup();
    const items = rows.map((row): ListedSticker => {
      const sha256 = String(row.sha256);
      return {
        sha256,
        animated: row.animated === 1,
        bytes: Number(row.bytes),
        kept: true,
        label: labelOf(this.store, sha256),
        sound: soundView(this.store, sound(sha256)),
      };
    });
    return {
      list: 'favorites' as const,
      source: 'app-state' as const,
      known,
      // Never an empty list that could pass for "none".
      items: known || total ? items : null,
      truncated: ready > limit,
      reading: this.reading !== undefined,
      reason: this.reason(known, coming),
      coming,
      unavailable: total - ready - coming,
    };
  }

  /** Reads again when a favorite may have a sound that no reading told of yet. */
  learnSounds(): void {
    if (this.soundMissing()) this.begin();
  }

  /** For who already found that one is not known: reads, and waits for it a little. */
  async waitForSounds(): Promise<void> {
    this.begin();
    if (!this.reading) return;
    let cancel = () => {};
    const late = new Promise<void>((resolve) => {
      cancel = this.io.schedule(resolve, LEARN_MS);
    });
    await Promise.race([this.reading, late]);
    cancel();
  }

  /** What is needed to send a favorite again, when its file is here. */
  find(sha256: string) {
    const row = this.store.db
      .prepare(`SELECT link FROM favorite_stickers WHERE sha256=? AND ${READY}`)
      .get(favoriteName(this.store, sha256) ?? sha256);
    if (!row) return undefined;
    const { width, height } = JSON.parse(String(row.link)) as Link;
    return {
      media: 'sticker' as const,
      mime: STICKER_MIME,
      ...(width && height ? { width, height } : {}),
    };
  }

  /** Something may have changed, or the connection did. Cheap enough to call after every event. */
  wake(delay = 500): void {
    if (this.ending.signal.aborted || this.bringing) return;
    const now = this.io.now();
    const at = now + delay;
    if (this.timer && this.timer.at <= at && this.timer.at > now - 5000) return;
    this.timer?.cancel();
    this.timer = {
      at,
      cancel: this.io.schedule(() => {
        this.timer = undefined;
        this.bringing = this.bring()
          .catch(() => MINUTE)
          .then((next) => {
            this.bringing = undefined;
            if (next !== undefined) this.wake(next);
          });
      }, delay),
    };
  }

  async close(): Promise<void> {
    this.ending.abort();
    this.timer?.cancel();
    await Promise.all([this.reading, this.bringing]);
  }

  private get known(): boolean {
    return this.store.get('favorite-stickers', 'read') !== undefined;
  }

  private soundMissing(): boolean {
    const read = this.store.get<Read>('favorite-stickers', 'read');
    return (
      this.store.db
        .prepare(
          `SELECT 1 FROM favorite_stickers WHERE favorite=1 AND ${NOT_TOLD} AND version>? LIMIT 1`,
        )
        .get(read?.sounds ? read.version : -1) !== undefined
    );
  }

  private begin(): void {
    if (this.reading || !this.canRead()) return;
    this.reading = this.read()
      // The disk refused what was read: a later request reads again.
      .catch(() => {})
      .finally(() => (this.reading = undefined));
  }

  private canRead(): boolean {
    const left = this.rest.until - this.io.now();
    return (
      !this.ending.signal.aborted &&
      this.source.ready() &&
      // More than the longest rest: the clock was set back.
      (left <= 0 || left > HOUR)
    );
  }

  private reason(known: boolean, coming: number) {
    const silent = this.links.silent();
    if (known ? !coming && !silent : this.reading) return null;
    if (!this.source.ready()) return 'not-connected' as const;
    if (!known) return 'read-failed' as const;
    if (this.keeper.resting()) return 'not-keeping' as const;
    return silent ? ('phone-not-answering' as const) : null;
  }

  private count(where: string): number {
    return Number(
      this.store.db
        .prepare(
          `SELECT count(*) AS count FROM favorite_stickers WHERE ${where}`,
        )
        .get()!.count,
    );
  }

  /** The journal tells how it ended, in totals alone. */
  private async read(): Promise<void> {
    const { signal } = this.ending;
    try {
      const { complete, version, found, ...totals } = await readFavorites(
        this.source.connected(),
        this.store,
        signal,
      );
      if (signal.aborted) return;
      const favorites = found.filter(({ favorite }) => favorite).length;
      this.store.transaction(() => {
        // What was found is there for certain, also when something may be missing.
        noteFavorites(this.store, found, version, {
          read: {
            complete,
            ...(complete ? {} : { cause: 'hash-mismatch' }),
            ...totals,
            favorites,
          },
        });
        if (complete) {
          // Whatever it did not find has no sound that anybody can tell of.
          this.store.db
            .prepare(
              `UPDATE favorite_stickers SET link=json_set(link,'$.sound',json('null')) WHERE ${NOT_TOLD} AND version<=?`,
            )
            .run(version);
          this.store.set('favorite-stickers', 'read', {
            version,
            at: this.io.now(),
            sounds: true,
          } satisfies Read);
        }
      });
      if (!complete || this.soundMissing()) this.failed();
      else this.rest = { failures: 0, until: 0 };
      this.wake(0);
    } catch (error) {
      if (signal.aborted) return;
      this.failed();
      changed(this.store, {
        read: { complete: false, cause: readingFailure(error) },
      });
    }
  }

  /** The next reading waits. Later changes bring a hash that agrees. */
  private failed(): void {
    const { failures } = this.rest;
    const rest = RESTS[Math.min(failures, RESTS.length - 1)]!;
    this.rest = { failures: failures + 1, until: this.io.now() + rest };
  }

  /** Keeps the files that are wanted. Says how long until there is another to try, if there is. */
  private async bring(): Promise<number | undefined> {
    const { signal } = this.ending;
    this.links.resume();
    while (!signal.aborted) {
      await this.takeKept();
      if (signal.aborted || !this.source.ready()) return undefined;
      // Nothing tells when the disk has room again.
      if (this.keeper.resting()) return MINUTE;
      const paused = this.paused();
      if (paused > 0) return paused;
      const now = this.io.now();
      const row = this.store.db
        .prepare(
          `SELECT sha256,link,attempts FROM favorite_stickers WHERE ${WANTED} AND next_at<=? ORDER BY attempts, changed_at DESC LIMIT 1`,
        )
        .get(now);
      if (row) {
        const link = JSON.parse(String(row.link)) as Link;
        const failures = Number(row.attempts);
        if (!(await this.fetch(String(row.sha256), link, failures)))
          return MINUTE;
        continue;
      }
      this.sounds.noteFavorites();
      const sound = this.sounds.next(now, this.keeper.keeping) ?? Infinity;
      if (typeof sound !== 'number') {
        if (!(await this.fetchSound(sound))) return MINUTE;
        continue;
      }
      // Only once nothing here is left to try.
      const phone = this.links.ask() ?? Infinity;
      if (!phone) continue;
      const next = this.store.db
        .prepare(
          `SELECT min(next_at) AS at FROM favorite_stickers WHERE ${WANTED}`,
        )
        .get()?.at;
      const wait = next == null ? Infinity : Math.max(Number(next) - now, 1000);
      const soonest = Math.min(phone, wait, sound);
      return soonest === Infinity ? undefined : soonest;
    }
    return undefined;
  }

  /** Most come from a message of this account, whose file is already here. */
  private async takeKept(): Promise<void> {
    const rows = this.store.db
      .prepare(
        `SELECT sha256 FROM favorite_stickers WHERE ${WANTED} AND ${KEPT}`,
      )
      .all();
    const isHere = this.store.db.prepare(
      'SELECT 1 FROM media_files WHERE sha256=?',
    );
    for (const row of rows) {
      if (this.ending.signal.aborted) return;
      const sha256 = String(row.sha256);
      const name = filesOf(this.store, sha256).find((one) => isHere.get(one));
      if (!name) continue;
      let file: Buffer | undefined;
      try {
        file = await this.library.whole(name);
      } catch {
        // One that cannot be read holds no other, and is brought again.
        continue;
      }
      if (file) this.stored(sha256, name, moves(file));
      else this.keeper.lost(name);
    }
  }

  /** What is left of the pause after trouble; none when the clock was set back. */
  private paused(): number {
    const left = this.pause - this.io.now();
    return left > PAUSE_MS ? 0 : left;
  }

  /** Brings one file. False when no other should be tried now. */
  private async fetch(
    sha256: string,
    recorded: Link,
    failures: number,
  ): Promise<boolean> {
    const link = this.links.next(sha256, recorded, failures);
    if (!link) {
      this.giveUp(sha256, true);
      return true;
    }
    const loaded = await this.load((host) => messageOf(link, host));
    if (!loaded) return false;
    if ('failed' in loaded) {
      const { failed, stop } = loaded;
      if (failed === 'gone') this.links.refused(sha256, link);
      else if (!this.wanted(sha256)) return !stop;
      else if (failed === 'too-large') this.giveUp(sha256, false);
      else this.later(sha256, recorded);
      return !stop;
    }
    const { file } = loaded;
    const isIts = await this.isIts(sha256, file, link, recorded);
    // Taken out, or everything was deleted, while it came.
    if (!this.wanted(sha256)) return true;
    const animated = moves(file);
    const name = sha256Of(file);
    // Not what the account has under that name.
    if (!isIts) this.links.refused(sha256, link);
    else if (animated === undefined) this.set(sha256, 'unsupported');
    else if (await this.keeper.keepFile(name, file))
      this.stored(sha256, name, animated);
    else return false;
    return true;
  }

  /**
   * Whether a file is the one of a favorite: by its name, or because the record of the account
   * points to it, whose name can be that of an older file. What a message or the phone says of a
   * file is no proof.
   */
  private async isIts(
    sha256: string,
    file: Buffer,
    { mediaKey }: Link,
    { fileEncSha256 }: Link,
  ): Promise<boolean> {
    if (filesOf(this.store, sha256).includes(sha256Of(file))) return true;
    return (
      fileEncSha256 !== null &&
      mediaKey !== null &&
      (await closedHash(file, mediaKey)) === fileEncSha256
    );
  }

  /** Brings the sound of a sticker, of a favorite or of a message. False as above. */
  private async fetchSound({
    sha256,
    attempts,
  }: {
    sha256: string;
    attempts: number;
  }): Promise<boolean> {
    const links = this.sounds.links({ ...NO_SOUND, sha256 });
    // After a failure another one comes first.
    const turn = attempts % (links.length || 1);
    for (const link of [...links.slice(turn), ...links.slice(0, turn)]) {
      const loaded = await this.load((host) => soundMessage(link, host));
      if (!loaded) return false;
      if ('failed' in loaded) {
        if (loaded.failed !== 'other') continue;
        this.sounds.later(sha256, attempts, this.io.now());
        return !loaded.stop;
      }
      if (sha256Of(loaded.file) !== sha256) continue;
      const favorite = this.sounds.favorites().has(sha256);
      // Everything was deleted, or the keeping was turned off, while it came.
      if (!this.sounds.wanted(sha256) || !(favorite || this.keeper.keeping))
        return true;
      if (!(await this.keeper.keepFile(sha256, loaded.file))) return false;
      if (favorite) changed(this.store);
      return true;
    }
    this.sounds.gone(sha256);
    return true;
  }

  /** One file from WhatsApp. Nothing when the connection ended, which says nothing about it. */
  private async load(
    message: (host: string) => WAMessage,
  ): Promise<Loaded | undefined> {
    const { signal } = this.ending;
    try {
      const host = this.source.connected().getMediaHost();
      const stream = await MediaStream.open(message(host), {
        data: { mimetype: null, bytes: null },
        cancel: signal,
      });
      const chunks: Buffer[] = [];
      for await (const chunk of stream.chunks()) chunks.push(chunk);
      this.failures = 0;
      return { file: Buffer.concat(chunks) };
    } catch (error) {
      if (signal.aborted || !this.source.ready()) return undefined;
      const { details } = Object(error) as { details?: { reason?: string } };
      const known = { 'media-expired': 'gone', 'media-too-large': 'too-large' };
      const failed = known[details?.reason as keyof typeof known] as
        'gone' | 'too-large' | undefined;
      if (failed) this.failures = 0;
      if (failed) return { failed, stop: false };
      if (++this.failures < TROUBLE && httpStatus(error) !== 429)
        return { failed: 'other', stop: false };
      this.failures = 0;
      this.pause = this.io.now() + PAUSE_MS;
      return { failed: 'other', stop: true };
    }
  }

  private wanted(sha256: string): boolean {
    return (
      this.store.db
        .prepare(`SELECT 1 FROM favorite_stickers WHERE sha256=? AND ${WANTED}`)
        .get(sha256) !== undefined
    );
  }

  private stored(
    sha256: string,
    file: string,
    animated: boolean | undefined,
  ): void {
    if (animated === undefined) {
      this.set(sha256, 'unsupported');
      return;
    }
    this.store.transaction(() => {
      // Unless a deletion of everything took it meanwhile.
      const { changes } = this.store.db
        .prepare(
          `UPDATE favorite_stickers SET state='stored',animated=?2,attempts=0,next_at=0
            WHERE sha256=?1 AND ?3 IN (SELECT sha256 FROM media_files)`,
        )
        .run(sha256, Number(animated), file);
      if (changes) noteFile(this.store, sha256, file);
      noteSound(this.store, this.sounds.of(sha256), true);
      changed(this.store);
    });
  }

  private set(sha256: string, state: State): void {
    this.store.transaction(() => {
      this.store.db
        .prepare('UPDATE favorite_stickers SET state=? WHERE sha256=?')
        .run(state, sha256);
      changed(this.store);
    });
  }

  private giveUp(sha256: string, spent: boolean): void {
    this.store.transaction(() => {
      this.links.gaveUp(sha256, spent);
      this.set(sha256, 'unavailable');
      // One whose kept file cannot be read is still wanted: not again at once.
      this.store.db
        .prepare('UPDATE favorite_stickers SET next_at=? WHERE sha256=?')
        .run(this.io.now() + HOUR, sha256);
    });
  }

  private later(sha256: string, recorded: Link): void {
    const attempts =
      Number(
        this.store.db
          .prepare('SELECT attempts FROM favorite_stickers WHERE sha256=?')
          .get(sha256)?.attempts,
      ) + 1;
    const wait = RETRIES[attempts - 1];
    if (wait === undefined) {
      this.links.failed(sha256, recorded);
      this.giveUp(sha256, true);
    } else
      this.store.db
        .prepare(
          `UPDATE favorite_stickers SET state='queued',attempts=?,next_at=? WHERE sha256=?`,
        )
        .run(attempts, this.io.now() + wait, sha256);
  }
}

const NO_SOUND = {
  directPath: null,
  mediaKey: null,
  mimetype: null,
  seconds: null,
};

/** The app state has the link and the key of a sticker as a message has them. */
const messageOf = (
  { directPath, mediaKey, mimetype }: Link,
  host: string,
): WAMessage => ({
  key: {},
  message: {
    stickerMessage: {
      // Where this account gets its files: without it the SDK takes the general address.
      url: `https://${host}${directPath}`,
      directPath,
      mimetype,
      mediaKey: Buffer.from(mediaKey ?? '', 'base64'),
    },
  },
});
