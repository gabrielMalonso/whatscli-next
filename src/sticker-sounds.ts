import type { WAMessage } from 'baileys';
import type { FavoriteSticker } from './app-state.js';
import { favoriteName, filesOf, READY } from './favorite-file.js';
import { stickersWithSound } from './sent-stickers.js';
import { messageSound } from './sticker-sound.js';
import type { StickerSound } from './sticker-sound.js';
import { SOUND_STICKER } from './store-schema.js';
import type { Store } from './store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** After each failure of one sound. Then it is given up. */
const RETRIES = [MINUTE, 10 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR];
/** Of one sound: an old one can be in hundreds of messages, all as dead as the first. */
const MOST_LINKS = 5;

type Link = FavoriteSticker['link'];
/** `null` for a sticker without a sound, and `undefined` while nobody knows. */
type Known = StickerSound | null | undefined;
/** What a client is told: `false` for none, `null` for not known. */
export type SoundView =
  { kept: boolean; seconds: number | null } | false | null;

const FAVORITES = `SELECT sha256,favorite,link,(SELECT given FROM favorite_sticker_links
  WHERE sha256=favorite_stickers.sha256) AS given FROM favorite_stickers`;

/**
 * Its file is wanted, if it is not here. `again` also for one that was given up: its message
 * is new, or has a new link. One that `media delete-all` took comes back in any case, because
 * only what is still wanted asks for it.
 */
export function noteSound(
  store: Pick<Store, 'db'>,
  sound: StickerSound | null | undefined,
  again: boolean,
): boolean {
  if (!sound?.sha256) return false;
  const { changes } = store.db
    .prepare(
      `INSERT INTO sticker_sounds(sha256) VALUES (?1) ON CONFLICT(sha256) DO UPDATE
        SET state='queued',attempts=0,next_at=0,sticker=NULL WHERE state='deleted' OR (?2 AND state<>'queued')`,
    )
    .run(sound.sha256, Number(again));
  return changes > 0;
}

/** Once: the sounds of the stickers that were stored before sounds were kept. */
export function noteOldSounds(
  store: Store,
  /** The message, when its media is one that is kept. */
  find: (rowid: number) => WAMessage | undefined,
): void {
  if (store.get('media', 'sounds-noted')) return;
  const rows = store.db
    .prepare(
      `SELECT messages.rowid AS id FROM messages JOIN media_messages ON message_rowid=messages.rowid
        WHERE ${SOUND_STICKER} AND state<>'deleted'`,
    )
    .all();
  store.transaction(() => {
    for (const { id } of rows) {
      const message = find(Number(id));
      if (message) noteSound(store, messageSound(message), false);
    }
    store.set('media', 'sounds-noted', true);
  });
}

export function soundView(
  store: Pick<Store, 'statement'>,
  sound: Known,
): SoundView {
  if (!sound) return sound === null ? false : null;
  const { sha256, seconds } = sound;
  const kept =
    sha256 !== null &&
    store.statement('SELECT 1 FROM media_files WHERE sha256=?').get(sha256) !==
      undefined;
  return { kept, seconds };
}

/**
 * The sound of each sticker, by the hash of its picture or the name of its favorite. The same
 * picture can come with a sound and without one: it has one if anything that shows here has it,
 * first the favorite and then the newest message.
 */
export class StickerSounds {
  constructor(private readonly store: Store) {}

  of(sticker: string): Known {
    const row = this.store
      .statement(`${FAVORITES} WHERE sha256=?`)
      .get(favoriteName(this.store, sticker) ?? sticker);
    const [found] = stickersWithSound(this.store, sticker);
    return choose(row, found?.sound);
  }

  /** The same for many at once: the messages are read a single time. */
  lookup(): (sticker: string) => Known {
    const messages = new Map<string, StickerSound>();
    for (const { sha256, sound } of stickersWithSound(this.store))
      if (!messages.has(sha256)) messages.set(sha256, sound);
    const favorite = this.store.db.prepare(`${FAVORITES} WHERE sha256=?`);
    return (sticker) => {
      const shown = filesOf(this.store, sticker).find((one) =>
        messages.has(one),
      );
      return choose(
        favorite.get(favoriteName(this.store, sticker) ?? sticker),
        shown === undefined ? undefined : messages.get(shown),
      );
    };
  }

  /** The favorite that has each sound: `media off` does not hold these. */
  favorites(): Map<string, string> {
    const sound = this.lookup();
    return new Map(
      this.store.db
        .prepare(`SELECT sha256 FROM favorite_stickers WHERE ${READY}`)
        .all()
        .flatMap(({ sha256 }) => {
          const known = sound(String(sha256))?.sha256;
          return known ? [[known, String(sha256)] as const] : [];
        }),
    );
  }

  /** Where this sound may be, the best place first. */
  links(sound: StickerSound): StickerSound[] {
    const links = new Map<string, StickerSound>();
    const add = (one: StickerSound | null | undefined) => {
      if (!one?.directPath || !one.mediaKey) return;
      if (one !== sound && one.sha256 !== sound.sha256) return;
      if (!links.has(one.directPath)) links.set(one.directPath, one);
    };
    add(sound);
    if (sound.sha256) {
      const rows = this.store.db
        .prepare(`${FAVORITES} WHERE instr(link,?1) OR instr(given,?1)`)
        .all(sound.sha256);
      for (const row of rows) for (const link of linksOf(row)) add(link?.sound);
      for (const found of stickersWithSound(this.store)) {
        if (links.size >= MOST_LINKS) break;
        add(found.sound);
      }
    }
    return [...links.values()];
  }

  /** The sounds of the favorites are wanted like those of messages. */
  noteFavorites(): void {
    const rows = this.store.db.prepare(`${FAVORITES} WHERE ${READY}`).all();
    for (const row of rows)
      for (const link of linksOf(row))
        noteSound(this.store, link?.sound, false);
  }

  /** The next one to bring, or how long until there is one. With `media off`, of the favorites alone. */
  next(
    now: number,
    keeping: boolean,
  ): { sha256: string; attempts: number } | number | undefined {
    const rows = this.store.db
      .prepare(
        `SELECT sha256,attempts,next_at FROM sticker_sounds WHERE state='queued'
          AND sha256 NOT IN (SELECT sha256 FROM media_files) ORDER BY next_at, attempts, rowid DESC`,
      )
      .all();
    if (!rows.length) return undefined;
    const favorites = keeping ? undefined : this.favorites();
    const row = rows.find(
      ({ sha256 }) => !favorites || favorites.has(String(sha256)),
    );
    if (!row) return undefined;
    const wait = Number(row.next_at) - now;
    // More than the longest one: the clock was set back.
    return wait > 0 && wait <= RETRIES.at(-1)!
      ? wait
      : { sha256: String(row.sha256), attempts: Number(row.attempts) };
  }

  wanted(sha256: string): boolean {
    return (
      this.store
        .statement(
          "SELECT 1 FROM sticker_sounds WHERE sha256=? AND state='queued'",
        )
        .get(sha256) !== undefined
    );
  }

  later(sha256: string, attempts: number, now: number): void {
    const wait = RETRIES[attempts];
    if (wait === undefined) this.gone(sha256);
    else
      this.store.db
        .prepare(
          "UPDATE sticker_sounds SET attempts=?,next_at=? WHERE sha256=? AND state='queued'",
        )
        .run(attempts + 1, now + wait, sha256);
  }

  /** No link gives it. The phone may be asked for that of a favorite (`sticker-links.ts`). */
  gone(sha256: string): void {
    this.store.db
      .prepare(
        "UPDATE sticker_sounds SET state='gone',sticker=? WHERE sha256=? AND state='queued'",
      )
      .run(this.favorites().get(sha256) ?? null, sha256);
  }
}

type Row = Record<string, unknown> | undefined;

/** What WhatsApp's record of a favorite says, and then what the phone gave for it. */
const linksOf = (row: Row): (Link | undefined)[] =>
  [row?.link, row?.given].map((link) =>
    typeof link === 'string' ? (JSON.parse(link) as Link) : undefined,
  );

function choose(row: Row, message: StickerSound | undefined): Known {
  if (row?.favorite !== 1) return message ?? null;
  const [record, given] = linksOf(row);
  const sounds = [record?.sound, given?.sound, message];
  return (
    sounds.find((sound) => sound?.sha256) ??
    sounds.find(Boolean) ??
    // The notice of a change does not carry it, and a reading does.
    (record?.sound === undefined ? undefined : null)
  );
}
