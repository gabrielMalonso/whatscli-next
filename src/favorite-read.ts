import {
  assertNodeErrorFree,
  decodeSyncdMutations,
  decodeSyncdSnapshot,
  downloadExternalPatch,
  extractSyncdPatches,
  getBinaryNodeChild,
  newLTHashState,
  proto,
} from 'baileys';
import type { BinaryNode, ChatMutation, WASocket } from 'baileys';
import {
  applyAppStatePage,
  getAppStateSyncKeyVersionIds,
} from 'baileys/lib/Utils/app-state.js';
import { favoriteStickerAction } from './app-state.js';
import type { FavoriteSticker } from './app-state.js';
import { httpStatus } from './media-facts.js';
import type { Store } from './store.js';

/** Where WhatsApp Web writes the favorites (measured with a real account on 2026-12-29). */
const COLLECTION = 'regular_low';
/** Far more than a collection has. */
const MAX_PAGES = 50;
const ANSWER_MS = 60_000;

type Page = Parameters<typeof applyAppStatePage>[1];
type SyncRecord = proto.ISyncdRecord | proto.ISyncdMutation;
type Keys = (
  ids: string[],
) => Promise<Record<string, proto.Message.IAppStateSyncKeyData>>;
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

const isMismatch = (error: unknown) =>
  error instanceof Error && error.name === 'LTHashMismatchError';

/**
 * Reads the whole collection again, from its first version, for the favorites that were
 * already there. It only asks: nothing of the account changes, neither at WhatsApp nor in the
 * SDK's own state.
 *
 * The SDK opens each record and checks its MACs, and any that fails ends the reading. The hash
 * of the collection is what tells of a missing record, and the device that writes a change
 * declares it, sometimes wrongly. One hash that agrees proves everything up to it, and a later
 * change without it is still whole: its own MAC and its place in the sequence were checked.
 */
export async function readFavorites(
  socket: Pick<WASocket, 'query' | 'getMediaHost'>,
  store: Pick<Store, 'getMany'>,
  signal: AbortSignal,
): Promise<Reading> {
  const keys = async (ids: string[]) =>
    Object.fromEntries(
      [
        ...store.getMany<proto.Message.IAppStateSyncKeyData>(
          'app-state-sync-key',
          ids,
        ),
      ].map(([id, key]) => [
        id,
        proto.Message.AppStateSyncKeyData.fromObject(key),
      ]),
    );
  let state = newLTHashState();
  let complete = false;
  let mismatches = 0;
  const favorites = new Map<string, FavoriteSticker>();
  /** Takes the snapshot, or one change. */
  const take = async (part: Page, host: string) => {
    const apply = (checked: boolean) =>
      applyAppStatePage(COLLECTION, part, state, keys, { signal }, host, {
        snapshot: checked,
        patch: checked,
      });
    // It begins again from there.
    if (part.snapshot) complete = false;
    let next: Awaited<ReturnType<typeof apply>>;
    try {
      next = await apply(true);
      complete = true;
    } catch (error) {
      if (!isMismatch(error)) throw error;
      // In a change, the SDK compares the hash after all the rest; in a snapshot, before.
      if (part.snapshot) await checkRecords(part.snapshot, keys);
      mismatches++;
      next = await apply(false);
    }
    signal.throwIfAborted();
    state = next.state;
    const stickers = Object.values(next.mutations).flatMap(
      (mutation) => favoriteOf(mutation) ?? [],
    );
    if (!stickers.length) return;
    const { snapshot, patches: changes } = part;
    const records: SyncRecord[] = [...(snapshot?.records ?? [])];
    for (const { mutations, externalMutations } of changes) {
      records.push(...(mutations ?? []));
      // The SDK brought these too, and kept them to itself.
      if (externalMutations)
        records.push(
          ...(await downloadExternalPatch(externalMutations, { signal }, host))
            .mutations,
        );
    }
    const whole = await withSounds(records, keys);
    for (const sticker of stickers) {
      const { sound = null, record } = whole.get(sticker.sha256)?.link ?? {};
      Object.assign(sticker.link, { sound }, record && { record });
      favorites.set(sticker.sha256, sticker);
    }
  };
  // The SDK waits for an answer, and a runtime that stops does not.
  const ended = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
  });
  ended.catch(() => {});
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    // The SDK's own type for an answer says nothing.
    const question = socket.query(
      {
        tag: 'iq',
        attrs: { to: 's.whatsapp.net', xmlns: 'w:sync:app:state', type: 'set' },
        content: [
          {
            tag: 'sync',
            attrs: {},
            content: [
              {
                tag: 'collection',
                attrs: {
                  name: COLLECTION,
                  version: String(state.version),
                  return_snapshot: String(!state.version),
                },
              },
            ],
          },
        ],
      },
      ANSWER_MS,
    );
    const reply = (await Promise.race([question, ended])) as BinaryNode;
    const answer = getBinaryNodeChild(
      getBinaryNodeChild(reply, 'sync'),
      'collection',
    );
    // WhatsApp can answer the question and refuse the collection.
    if (answer) assertNodeErrorFree(answer);
    if (answer?.attrs.type === 'error') throw new Error('Refused');
    const host = socket.getMediaHost();
    const { [COLLECTION]: page } = await extractSyncdPatches(
      reply,
      { signal },
      host,
    );
    if (!page) throw new Error('No collection in the answer');
    const { version } = state;
    if (page.snapshot)
      await take({ snapshot: page.snapshot, patches: [] }, host);
    for (const patch of page.patches) await take({ patches: [patch] }, host);
    if (!page.hasMorePatches) {
      // An answer without any record proves nothing about an account that has some.
      if (!state.version) throw new Error('Nothing in the answer');
      return {
        complete,
        version: state.version,
        records: Object.keys(state.indexValueMap).length,
        mismatches,
        sounds: soundTotals([...favorites.values()]),
        found: [...favorites.values()],
      };
    }
    if (state.version <= version) throw new Error('The answer did not advance');
  }
  throw new Error('Too many pages');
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

/** Every record of a snapshot opens with a key of the account, and is the one that was written. */
async function checkRecords(
  snapshot: proto.ISyncdSnapshot,
  keys: Keys,
): Promise<void> {
  const { state } = await decodeSyncdSnapshot(
    COLLECTION,
    snapshot,
    async (id) => (await keys([id]))[id],
    undefined,
    true,
  );
  // The SDK leaves out in silence each one that does not pass.
  if (Object.keys(state.indexValueMap).length !== snapshot.records?.length)
    throw new Error('A record does not open');
}

/** Why a reading failed, in words that carry nothing of the account. */
export function readingFailure(error: unknown): string {
  const { data } = Object(error) as { data?: unknown };
  if ((data as { isMissingKey?: unknown } | null)?.isMissingKey)
    return 'missing-key';
  const code = typeof data === 'number' ? data : httpStatus(error);
  return code === undefined ? 'other' : `code-${code}`;
}
