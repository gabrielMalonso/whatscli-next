import {
  assertNodeErrorFree,
  decodeSyncdSnapshot,
  extractSyncdPatches,
  getBinaryNodeChild,
  newLTHashState,
  proto,
} from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';
import { applyAppStatePage } from 'baileys/lib/Utils/app-state.js';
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
type Reading = {
  /** False when nothing proves that no record is missing. */
  complete: boolean;
  version: number;
  records: number;
  /** Changes whose writer declared another hash of the collection than the one it has. */
  mismatches: number;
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
    for (const mutation of Object.values(next.mutations)) {
      // One that is retired carries the old action, and the new one is another record.
      if (mutation.operation === proto.SyncdMutation.SyncdOperation.REMOVE)
        continue;
      const sticker = favoriteStickerAction(mutation);
      if (sticker) favorites.set(sticker.sha256, sticker);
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
        found: [...favorites.values()],
      };
    }
    if (state.version <= version) throw new Error('The answer did not advance');
  }
  throw new Error('Too many pages');
}

/** Every record of a snapshot opens with a key of the account, and is the one that was written. */
async function checkRecords(
  snapshot: proto.ISyncdSnapshot,
  keys: (
    ids: string[],
  ) => Promise<Record<string, proto.Message.IAppStateSyncKeyData>>,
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
