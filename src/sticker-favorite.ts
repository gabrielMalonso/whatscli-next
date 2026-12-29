import { jidDecode, normalizeMessageContent, proto } from 'baileys';
import type { WAMessage, WAPatchCreate } from 'baileys';
import type { FavoriteSticker } from './app-state.js';
import { CommandError } from './errors.js';
import { declaredHash } from './media-facts.js';
import type { FavoriteRequest } from './media-request.js';
import { isViewOnce } from './output.js';
import { hasSound, messageSticker } from './sent-stickers.js';
import { STICKER_MIME } from './sticker.js';
import type { Store } from './store.js';

type Link = FavoriteSticker['link'];
type Sticker = Pick<FavoriteSticker, 'sha256' | 'link'>;

const refusals = {
  'sticker-not-kept':
    'No message or favorite here shows a sticker with that SHA-256. Use one that stickers lists',
  'not-a-sticker': 'That message has no sticker',
  'unsupported-sticker':
    'Stickers in Lottie or with sound cannot be changed here',
  'view-once': 'This message can be seen once, on the phone only',
  'sticker-link-missing':
    'What is stored of that sticker does not say where its file is, or lacks its key or hash',
} as const;
type Refusal = keyof typeof refusals;

const refuse = (reason: Refusal): CommandError =>
  new CommandError(
    'PRECONDITION_FAILED',
    `${refusals[reason]}; nothing was changed`,
    { details: { reason } },
  );

/** Whether other devices can bring the file by it. */
const isWhole = ({ directPath, mediaKey, fileEncSha256 }: Link): boolean =>
  Boolean(directPath && mediaKey && fileEncSha256);

/** The sticker of a stored message, or why it cannot be a favorite. */
function stickerOf(
  store: Pick<Store, 'statement' | 'messageRowid'>,
  message: WAMessage,
): Sticker | Refusal {
  if (isViewOnce(message.message)) return 'view-once';
  const content = normalizeMessageContent(message.message);
  // The SDK does not unwrap this one.
  if (content?.lottieStickerMessage) return 'unsupported-sticker';
  if (!content?.stickerMessage) return 'not-a-sticker';
  // Stored bytes are base64 text; this makes them bytes again.
  const media = proto.Message.StickerMessage.fromObject(content.stickerMessage);
  if (media.mimetype !== STICKER_MIME || media.isLottie || media.audioMessage)
    return 'unsupported-sticker';
  const text = (bytes: Uint8Array | null | undefined) =>
    bytes?.length ? Buffer.from(bytes).toString('base64') : null;
  const link: Link = {
    directPath: media.directPath || null,
    mediaKey: text(media.mediaKey),
    fileEncSha256: text(media.fileEncSha256),
    mimetype: STICKER_MIME,
    width: media.width || null,
    height: media.height || null,
    other: false,
  };
  // The kept file says it for certain; without one, the sender does.
  const kept = store
    .statement('SELECT sha256 FROM media_messages WHERE message_rowid=?')
    .get(store.messageRowid(message.key) ?? -1)?.sha256;
  const sha256 = kept ? String(kept) : declaredHash(media);
  if (!sha256 || !isWhole(link)) return 'sticker-link-missing';
  const sticker: Sticker = { sha256, link };
  return sticker;
}

/** The sticker that a request names, with a link to an upload that already exists. */
export function stickerToFavorite(
  store: Store,
  request: FavoriteRequest,
): Sticker {
  if ('target' in request) {
    const { jid, target } = request;
    const found = stickerOf(store, store.mediaMessage({ jid, ...target }));
    if (typeof found === 'string') throw refuse(found);
    return found;
  }
  const { sticker: sha256, value } = request;
  const row = store
    .statement('SELECT link,state FROM favorite_stickers WHERE sha256=?')
    .get(sha256);
  if (row?.state === 'unsupported' || hasSound(store, sha256))
    throw refuse('unsupported-sticker');
  const message = messageSticker(store, sha256)?.message;
  if (!row && !message) throw refuse('sticker-not-kept');
  const found = message && stickerOf(store, message);
  const shown = typeof found === 'object' ? found.link : undefined;
  const recorded = row && (JSON.parse(String(row.link)) as Link);
  // The link of the newest message lasts longer; what goes away keeps the one it has.
  const links = value ? [shown, recorded] : [recorded, shown];
  const whole = links.find((one) => one && isWhole(one));
  if (!whole) throw refuse('sticker-link-missing');
  return { sha256, link: whole };
}

/** The app-state record of a favorite, in the form seen in WhatsApp Web, which takes one out with it too. */
export function favoritePatch(
  sticker: Sticker,
  isFavorite: boolean,
  me: string | undefined,
  now: number,
): WAPatchCreate {
  const { directPath, mediaKey, fileEncSha256, mimetype, width, height } =
    sticker.link;
  const device = jidDecode(me)?.device;
  return {
    type: 'regular_low',
    index: [
      'favoriteSticker',
      Buffer.from(sticker.sha256, 'hex').toString('base64'),
    ],
    apiVersion: 7,
    operation: proto.SyncdMutation.SyncdOperation.SET,
    syncAction: {
      timestamp: now,
      stickerAction: {
        directPath,
        mediaKey: Buffer.from(mediaKey!, 'base64'),
        fileEncSha256: Buffer.from(fileEncSha256!, 'base64'),
        mimetype,
        ...(width && height ? { width, height } : {}),
        isFavorite,
        ...(device ? { deviceIdHint: device } : {}),
      },
    },
  };
}

/** For a client that draws the message: nothing for a sticker that cannot be a favorite. */
export function stickerMark(
  store: Pick<Store, 'statement' | 'get' | 'messageRowid'>,
  message: WAMessage,
): { sha256: string; favorite: boolean | null } | undefined {
  const found = stickerOf(store, message);
  if (typeof found === 'string') return undefined;
  const { sha256 } = found;
  const row = store
    .statement('SELECT favorite FROM favorite_stickers WHERE sha256=?')
    .get(sha256);
  // Before the whole list was read, one that nobody told of is not known.
  const none = store.get('favorite-stickers', 'read') ? false : null;
  return { sha256, favorite: row ? row.favorite === 1 : none };
}
