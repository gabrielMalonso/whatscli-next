import { jidDecode, normalizeMessageContent, proto } from 'baileys';
import type { WAMessage, WAPatchCreate } from 'baileys';
import type { FavoriteSticker } from './app-state.js';
import { CommandError } from './errors.js';
import { declaredHash } from './media-facts.js';
import { favoriteName } from './favorite-file.js';
import type { FavoriteRequest } from './media-request.js';
import { isViewOnce } from './output.js';
import { messageSticker, stickersWithSound } from './sent-stickers.js';
import { STICKER_MIME } from './sticker.js';
import { soundFrom } from './sticker-sound.js';
import { StickerSounds } from './sticker-sounds.js';
import type { Store } from './store.js';

type Link = FavoriteSticker['link'];
type Sticker = Pick<FavoriteSticker, 'sha256' | 'link'> & {
  /** The sound of a message, with the fields that the record of a favorite has. */
  audio?: proto.StickerAudio;
};

const refusals = {
  'sticker-not-kept':
    'No message or favorite here shows a sticker with that SHA-256. Use one that stickers lists',
  'not-a-sticker': 'That message has no sticker',
  'unsupported-sticker': 'Stickers in Lottie cannot be changed here',
  'sound-unknown':
    'It is not known yet whether that sticker has a sound, which would be lost. List the favorites and try again',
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
  if (media.mimetype !== STICKER_MIME || media.isLottie)
    return 'unsupported-sticker';
  const { audioMessage } = media;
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
    sound: audioMessage ? soundFrom(audioMessage) : null,
  };
  // The kept file says it for certain; without one, the sender does.
  const kept = store
    .statement('SELECT sha256 FROM media_messages WHERE message_rowid=?')
    .get(store.messageRowid(message.key) ?? -1)?.sha256;
  const sha256 = kept ? String(kept) : declaredHash(media);
  if (!sha256 || !isWhole(link)) return 'sticker-link-missing';
  // It knows neither the context nor the sidecar of a message, and leaves them out.
  const audio = audioMessage && proto.StickerAudio.fromObject(audioMessage);
  const sticker: Sticker = { sha256, link, ...(audio ? { audio } : {}) };
  return sticker;
}

/** Whether nothing is missing for its sound, if it has one, to be written with it. */
const canBeAdded = ({ audio }: Sticker): boolean =>
  !audio ||
  Boolean(
    audio.directPath &&
    audio.mediaKey?.length &&
    audio.fileEncSha256?.length &&
    audio.fileSha256?.length,
  );

/**
 * The sticker that a request names, with a link to an upload that already exists. `learn` waits a
 * little for a reading, when the record in WhatsApp may have a sound that nobody told of here.
 */
export async function stickerToFavorite(
  store: Store,
  request: FavoriteRequest,
  learn: () => Promise<void>,
): Promise<Sticker> {
  let sha256 = 'sticker' in request ? request.sticker : '';
  if ('target' in request) {
    const { jid, target } = request;
    const found = stickerOf(store, store.mediaMessage({ jid, ...target }));
    if (typeof found === 'string') throw refuse(found);
    ({ sha256 } = found);
  }
  const row = rowOf(store, sha256);
  const unread = !request.value && !store.get('favorite-stickers', 'read');
  if (row ? row.link.sound === undefined : unread) await learn();
  const sticker = select(store, request);
  // The record that WhatsApp has of it can have the name of an older file, and two can share one.
  const named = 'sticker' in request ? request.sticker : sticker.sha256;
  return { ...sticker, sha256: favoriteName(store, named) ?? named };
}

function select(store: Store, request: FavoriteRequest): Sticker {
  const { value } = request;
  if ('target' in request) {
    const { jid, target } = request;
    const found = stickerOf(store, store.mediaMessage({ jid, ...target }));
    if (typeof found === 'string') throw refuse(found);
    const row = rowOf(store, found.sha256);
    const record = recordOf(found.sha256, row?.link);
    if (!value) return record ?? found;
    if (!canBeAdded(found)) throw refuse('sticker-link-missing');
    if (found.audio) return completed(found, row?.link);
    // The same picture without the sound that the favorite has: that one goes on.
    if (record) return withLink(record);
    if (row?.favorite && row.link.sound === undefined)
      throw refuse('sound-unknown');
    return found;
  }
  const { sticker: sha256 } = request;
  const row = rowOf(store, sha256);
  if (row?.state === 'unsupported') throw refuse('unsupported-sticker');
  const message = messageSticker(store, sha256)?.message;
  if (!row && !message) throw refuse('sticker-not-kept');
  const recorded = row?.link;
  const record = recordOf(sha256, recorded);
  if (!value && record) return record;
  if (value) {
    const known = recorded?.sound || new StickerSounds(store).of(sha256);
    // One taken out is of no list, and its record may still have a sound.
    const sound = known ?? (recorded ? recorded.sound : known);
    if (sound === undefined) throw refuse('sound-unknown');
    if (sound) {
      // The link of the newest message lasts longer.
      for (const one of stickersWithSound(store, sha256)) {
        if (one.sound.sha256 !== sound.sha256) continue;
        const found = stickerOf(store, one.message);
        if (typeof found === 'object' && canBeAdded(found))
          return completed(found, recorded);
      }
      if (record) return withLink(record);
      // Without one, the record of the favorite has no sound to lose.
      if (recorded?.sound !== null) throw refuse('sticker-link-missing');
    }
  }
  const found = message && stickerOf(store, message);
  const shown = typeof found === 'object' ? found.link : undefined;
  // What goes away keeps the link that it has.
  const links = value ? [shown, recorded] : [recorded, shown];
  const whole = links.find((one) => one && isWhole(one));
  if (!whole) throw refuse('sticker-link-missing');
  return { sha256, link: whole };
}

/**
 * A sticker of a message, with what only the record says of that same sound: a message can leave
 * out how long it is, and its link is the newer one.
 */
function completed(sticker: Sticker, link: Link | undefined): Sticker {
  const { audio } = sticker;
  if (!audio || !link?.record) return sticker;
  const recorded = proto.SyncActionValue.StickerAction.decode(
    Buffer.from(link.record, 'base64'),
  ).audio;
  if (
    !recorded?.fileSha256?.length ||
    !Buffer.from(recorded.fileSha256).equals(audio.fileSha256!)
  )
    return sticker;
  const { seconds, waveform, mimetype } = recorded;
  return {
    ...sticker,
    audio: proto.StickerAudio.fromObject({
      ...audio,
      ...(!audio.seconds && seconds ? { seconds } : {}),
      ...(!audio.waveform?.length && waveform?.length ? { waveform } : {}),
      ...(!audio.mimetype && mimetype ? { mimetype } : {}),
    }),
  };
}

/** A favorite with a sound as WhatsApp has it, to be written again whole. */
const recordOf = (
  sha256: string,
  link: Link | undefined,
): Sticker | undefined => (link?.record ? { sha256, link } : undefined);

function withLink(sticker: Sticker): Sticker {
  if (!isWhole(sticker.link)) throw refuse('sticker-link-missing');
  return sticker;
}

function rowOf(store: Pick<Store, 'statement'>, sha256: string) {
  const row = store
    .statement(
      'SELECT sha256,link,state,favorite FROM favorite_stickers WHERE sha256=?',
    )
    .get(favoriteName(store, sha256) ?? sha256);
  return (
    row && {
      sha256: String(row.sha256),
      link: JSON.parse(String(row.link)) as Link,
      state: row.state,
      favorite: row.favorite === 1,
    }
  );
}

/** The app-state record of a favorite, in the form seen in WhatsApp Web, which takes one out with it too. */
export function favoritePatch(
  sticker: Sticker,
  isFavorite: boolean,
  me: string | undefined,
  now: number,
): WAPatchCreate {
  const { link, audio } = sticker;
  const { StickerAction } = proto.SyncActionValue;
  const written = link.record
    ? StickerAction.decode(Buffer.from(link.record, 'base64'))
    : {
        directPath: link.directPath,
        mediaKey: Buffer.from(link.mediaKey!, 'base64'),
        fileEncSha256: Buffer.from(link.fileEncSha256!, 'base64'),
        mimetype: link.mimetype,
        ...(link.width && link.height
          ? { width: link.width, height: link.height }
          : {}),
        ...(audio ? { audio } : {}),
      };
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
        ...written,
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
  const row = rowOf(store, sha256);
  // It can still be taken out.
  if (!canBeAdded(found) && !row?.favorite) return undefined;
  // Before the whole list was read, one that nobody told of is not known.
  const none = store.get('favorite-stickers', 'read') ? false : null;
  return row
    ? { sha256: row.sha256, favorite: row.favorite }
    : { sha256, favorite: none };
}
