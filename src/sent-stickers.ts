import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import type { FavoriteSticker } from './app-state.js';
import { favoriteName, filesOf } from './favorite-file.js';
import { takenFrom } from './forward.js';
import type { FileContent } from './send-media.js';
import { declaredHash } from './media-facts.js';
import { mediaContent } from './media.js';
import { byteCount, isViewOnce } from './output.js';
import { decodeMessage } from './store-codec.js';
import { ANY_STICKER, SENT_STICKER, SOUND_STICKER } from './store-schema.js';
import type { StickerSound } from './sticker-sound.js';
import type { SoundView } from './sticker-sounds.js';
import { STICKER_MIME } from './sticker.js';
import type { Store } from './store.js';

/** One row of `stickers`: it can be drawn, and sent again by its hash. */
export type ListedSticker = {
  sha256: string;
  animated: boolean;
  bytes: number | null;
  /** The file is on this machine. */
  kept: boolean;
  /** What its sender says that it shows, for who cannot see it. */
  label: string | null;
  /** False for none, and null while it is not known. */
  sound: SoundView;
};

type FoundSticker = {
  sha256: string;
  message: WAMessage;
  /** What is needed to send it again. */
  media: Omit<FileContent, 'caption' | 'score' | 'mentions'> & {
    media: 'sticker';
  };
  /** Of this very message. */
  sound?: StickerSound;
};

const base64Of = (sha256: string) =>
  Buffer.from(sha256, 'hex').toString('base64');
const stringOf = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

/** The sticker of a stored message, when it still shows one that can go again. */
function stickerIn(
  store: Store,
  row: Record<string, unknown>,
): FoundSticker | undefined {
  const message = decodeMessage(String(row.json));
  if (isViewOnce(message.message) || store.deletion(message.key))
    return undefined;
  const { media, sound } = takenFrom(message) ?? {};
  if (media?.media !== 'sticker') return undefined;
  // The kept file says it for certain; without one, the sender does.
  const sha256 = stringOf(row.sha256) ?? declaredHash(mediaContent(message));
  return sha256
    ? {
        sha256,
        message,
        media: { ...media, media: 'sticker' },
        ...(sound ? { sound } : {}),
      }
    : undefined;
}

const rowsOf = (messages: string) =>
  `SELECT json,sha256 FROM ${messages} LEFT JOIN media_messages ON message_rowid=messages.rowid WHERE`;
const ROWS = rowsOf('messages');
/** Named, because SQLite would take the index of all the stickers, received too. */
const SENT_ROWS = `${rowsOf('messages INDEXED BY message_sent_sticker')} ${SENT_STICKER}`;
const SOUND_ROWS = `${rowsOf('messages INDEXED BY message_sound_sticker')} ${SOUND_STICKER}`;
/** Of one sticker: an old one can be in hundreds of messages, all as dead as the first. */
const MOST_LINKS = 5;

/** From the newest message that still shows it, of those whose file was kept. */
function keptSticker(store: Store, sha256: string): FoundSticker | undefined {
  const rows = store.db
    .prepare(`${ROWS} media_messages.sha256=? ORDER BY messages.rowid DESC`)
    .iterate(sha256);
  for (const row of rows) {
    const found = stickerIn(store, row);
    if (found) return found;
  }
  return undefined;
}

/**
 * A sticker by the hash of its file, or by the name of its favorite: one that was kept, or else
 * one that the account sent.
 */
export function messageSticker(
  store: Store,
  sha256: string,
): FoundSticker | undefined {
  const files = filesOf(store, sha256);
  for (const file of files) {
    const kept = keptSticker(store, file);
    if (kept) return kept;
  }
  for (const file of files) {
    const rows = store.db
      .prepare(`${SENT_ROWS} AND instr(json,?) ORDER BY timestamp DESC`)
      .iterate(base64Of(file));
    for (const row of rows) {
      const found = stickerIn(store, row);
      // One that quotes it has its hash too.
      if (found?.sha256 === file) return found;
    }
  }
  return undefined;
}

/** Where the newest messages that still show this sticker have its file, unless it is known to be gone. */
export function stickerLinks(
  store: Store,
  sha256: string,
): FavoriteSticker['link'][] {
  const files = filesOf(store, sha256);
  const rows = store.db
    .prepare(
      `${ROWS} ${ANY_STICKER} AND EXISTS (SELECT 1 FROM json_each(?) WHERE instr(messages.json,value))
        AND state IS NOT 'expired' ORDER BY timestamp DESC`,
    )
    .iterate(JSON.stringify(files.map(base64Of)));
  const links = new Map<string, FavoriteSticker['link']>();
  for (const row of rows) {
    const found = stickerIn(store, row);
    if (!found || !files.includes(found.sha256)) continue;
    // Stored bytes are base64 text; this makes them bytes again.
    const { directPath, mediaKey } = proto.Message.StickerMessage.fromObject(
      mediaContent(found.message),
    );
    const { width = null, height = null } = found.media;
    if (!directPath || !mediaKey?.length || links.has(directPath)) continue;
    links.set(directPath, {
      directPath,
      mediaKey: Buffer.from(mediaKey).toString('base64'),
      fileEncSha256: null,
      mimetype: STICKER_MIME,
      width,
      height,
      other: false,
    });
    if (links.size === MOST_LINKS) break;
  }
  return [...links.values()];
}

/** Those of the messages here that have a sound, the newest first; of one sticker, or of all. */
export function* stickersWithSound(
  store: Store,
  sha256?: string,
): Generator<FoundSticker & { sound: StickerSound }> {
  if (sha256 === undefined) yield* soundsIn(store);
  else for (const file of filesOf(store, sha256)) yield* soundsIn(store, file);
}

function* soundsIn(
  store: Store,
  sha256?: string,
): Generator<FoundSticker & { sound: StickerSound }> {
  const [one, values] =
    sha256 === undefined
      ? ['', []]
      : [
          'AND (media_messages.sha256=? OR instr(json,?))',
          [sha256, base64Of(sha256)],
        ];
  const rows = store.db
    .prepare(
      `${SOUND_ROWS} ${one} ORDER BY timestamp DESC, messages.rowid DESC`,
    )
    .iterate(...values);
  for (const row of rows) {
    const found = stickerIn(store, row);
    if (found?.sound && (!sha256 || found.sha256 === sha256))
      yield { ...found, sound: found.sound };
  }
}

export const labelOf = (store: Store, sha256: string): string | null =>
  filesOf(store, sha256)
    .map((file) => label(keptSticker(store, file)))
    .find((one) => one !== null) ?? null;

const label = (found: FoundSticker | undefined): string | null =>
  stringOf(
    (found?.media.marks as { accessibilityLabel?: unknown } | undefined)
      ?.accessibilityLabel,
  );

/** The stickers that the account sent, from any of its devices, the last one first. */
export function recentStickers(
  store: Store,
  limit: number,
  sound: (sha256: string) => SoundView,
) {
  const rows = store.db
    .prepare(`${SENT_ROWS} ORDER BY timestamp DESC, messages.rowid DESC`)
    .iterate();
  const kept = store.db.prepare('SELECT bytes FROM media_files WHERE sha256=?');
  const items = new Map<string, ListedSticker>();
  let truncated = false;
  for (const row of rows) {
    const found = stickerIn(store, row);
    if (!found) continue;
    // A favorite can have another name than the hash of its file, and is told by it everywhere.
    const sha256 = favoriteName(store, found.sha256) ?? found.sha256;
    if (items.has(sha256)) continue;
    truncated = items.size === limit;
    if (truncated) break;
    const media = mediaContent(found.message);
    const file = filesOf(store, sha256)
      .map((one) => kept.get(one))
      .find(Boolean);
    items.set(sha256, {
      sha256,
      animated: 'isAnimated' in media && media.isAnimated === true,
      bytes: file ? Number(file.bytes) : byteCount(media.fileLength),
      kept: file !== undefined,
      label: label(found),
      sound: sound(sha256),
    });
  }
  return {
    list: 'recent' as const,
    source: 'messages' as const,
    // Of what is stored here, which may not be all that the account ever sent.
    known: true as const,
    items: [...items.values()],
    truncated,
  };
}
