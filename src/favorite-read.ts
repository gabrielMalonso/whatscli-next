import { decodeSyncdMutations, newLTHashState, proto } from 'baileys';
import type { ChatMutation, WASocket } from 'baileys';
import { getAppStateSyncKeyVersionIds } from 'baileys/lib/Utils/app-state.js';
import { keysOf, nothingRead, readCollection } from './app-state-read.js';
import type { Keys, SyncRecord } from './app-state-read.js';
import { favoriteStickerAction } from './app-state.js';
import type { FavoriteSticker } from './app-state.js';
import type { Store } from './store.js';

/** Where WhatsApp Web writes the favorites (measured with a real account on 2026-12-29). */
const COLLECTION = 'regular_low';

type Reading = {
  /** False when nothing proves that no record is missing. */
  complete: boolean;
  version: number;
  records: number;
  /** Changes whose writer declared another hash of the collection than the one it has. */
  mismatches: number;
  /** Of the favorites with a sound: how many, and in how many of them each field was written. */
  sounds: { favorites: number; fields: Record<string, number> };
  found: FavoriteSticker[];
};

/** Reads the whole collection again, for the favorites that were already there: see `readCollection`. */
export async function readFavorites(
  socket: Pick<WASocket, 'query' | 'getMediaHost'>,
  store: Pick<Store, 'getMany'>,
  signal: AbortSignal,
): Promise<Reading> {
  const keys = keysOf(store);
  const favorites = new Map<string, FavoriteSticker>();
  const { state, complete, mismatches } = await readCollection(
    COLLECTION,
    socket,
    keys,
    signal,
    nothingRead(),
    async ({ mutations, records }) => {
      const stickers = Object.values(mutations).flatMap(
        (mutation) => favoriteOf(mutation) ?? [],
      );
      if (!stickers.length) return;
      const whole = await withSounds(await records(), keys);
      for (const sticker of stickers) {
        const { sound = null, record } = whole.get(sticker.sha256)?.link ?? {};
        Object.assign(sticker.link, { sound }, record && { record });
        favorites.set(sticker.sha256, sticker);
      }
    },
  );
  return {
    complete,
    version: state.version,
    records: Object.keys(state.indexValueMap).length,
    mismatches,
    sounds: soundTotals([...favorites.values()]),
    found: [...favorites.values()],
  };
}

/** One that is retired carries the old action, and the new one is another record. */
const favoriteOf = (mutation: ChatMutation & { operation?: unknown }) =>
  mutation.operation === proto.SyncdMutation.SyncdOperation.REMOVE
    ? undefined
    : favoriteStickerAction(mutation);

/**
 * The favorites with a sound among records that already passed. The core of the SDK, which checks
 * them, rewrites each action without the fields that it does not know, and this is one. The other
 * decoder of the SDK keeps it.
 */
async function withSounds(
  all: SyncRecord[],
  keys: Keys,
): Promise<Map<string, FavoriteSticker>> {
  const records = all.filter((one) => !('record' in one) || one.record);
  const found = new Map<string, FavoriteSticker>();
  const [first, ...older] = getAppStateSyncKeyVersionIds('');
  // An ID can have several keys. A record opens with one of them, and is left out with the others.
  for (const version of [first!, ...older]) {
    let known = version === first;
    await decodeSyncdMutations(
      records,
      newLTHashState(),
      async (id) => {
        const versions = await keys([id, id + version]);
        if (versions[id + version]) known = true;
        return versions[id + version] ?? versions[id];
      },
      (mutation) => {
        const sticker = favoriteOf(mutation);
        if (sticker?.link.sound) found.set(sticker.sha256, sticker);
      },
      true,
    );
    if (!known) break;
  }
  return found;
}

/** For who measures how WhatsApp writes them: names of fields, never what they have. */
function soundTotals(found: FavoriteSticker[]): Reading['sounds'] {
  const { StickerAction } = proto.SyncActionValue;
  const fields: Record<string, number> = {};
  const records = found.flatMap(({ favorite, link: { record } }) =>
    favorite && record ? [Buffer.from(record, 'base64')] : [],
  );
  for (const record of records) {
    const action = StickerAction.decode(record);
    for (const name of [
      ...Object.keys(action),
      ...Object.keys(action.audio ?? {}).map((one) => `audio.${one}`),
    ])
      fields[name] = (fields[name] ?? 0) + 1;
  }
  return { favorites: records.length, fields };
}
