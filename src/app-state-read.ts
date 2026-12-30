import { setImmediate } from 'node:timers/promises';
import {
  assertNodeErrorFree,
  decodeSyncdSnapshot,
  downloadExternalPatch,
  extractSyncdPatches,
  getBinaryNodeChild,
  newLTHashState,
  proto,
} from 'baileys';
import type { BinaryNode, WAPatchName, WASocket } from 'baileys';
import { applyAppStatePage } from 'baileys/lib/Utils/app-state.js';
import { httpStatus } from './media-facts.js';
import type { Store } from './store.js';

/** Far more than a collection has. */
const MAX_PAGES = 50;
const ANSWER_MS = 60_000;

type Page = Parameters<typeof applyAppStatePage>[1];
type Applied = Awaited<ReturnType<typeof applyAppStatePage>>;
export type SyncRecord = proto.ISyncdRecord | proto.ISyncdMutation;
export type Keys = (
  ids: string[],
) => Promise<Record<string, proto.Message.IAppStateSyncKeyData>>;

/** Where a reading of a collection got to, for the next one to go on from there. */
export type Reading = {
  state: Applied['state'];
  /** False when nothing proves that no record is missing. */
  complete: boolean;
  /** Changes whose writer declared another hash of the collection than the one it has. */
  mismatches: number;
};
export const nothingRead = (): Reading => ({
  state: newLTHashState(),
  complete: false,
  mismatches: 0,
});

/** The keys of the account that open the records, as the SDK keeps them. */
export const keysOf =
  (store: Pick<Store, 'getMany'>): Keys =>
  async (ids) =>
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

const isMismatch = (error: unknown) =>
  error instanceof Error && error.name === 'LTHashMismatchError';

/**
 * Reads a collection of the app state, from its first version or from where another reading
 * ended. It only asks: nothing of the account changes, neither at WhatsApp nor in the SDK's own
 * state.
 *
 * The SDK opens each record and checks its MACs, and any that fails ends the reading. The hash
 * of the collection is what tells of a missing record, and the device that writes a change
 * declares it, sometimes wrongly. One hash that agrees proves everything up to it, and a later
 * change without it is still whole: its own MAC and its place in the sequence were checked.
 *
 * `take` gets each checked part, the snapshot or one change. The records of a snapshot replace
 * all the ones from before it.
 */
export async function readCollection(
  collection: WAPatchName,
  socket: Pick<WASocket, 'query' | 'getMediaHost'>,
  keys: Keys,
  signal: AbortSignal,
  from: Reading,
  take: (part: {
    mutations: Applied['mutations'];
    isSnapshot: boolean;
    /** As they were written, before the core of the SDK opened them. */
    records: () => Promise<SyncRecord[]>;
  }) => void | Promise<void>,
): Promise<Reading> {
  let { state, complete, mismatches } = from;
  const apply = async (part: Page, host: string) => {
    const open = (checked: boolean) =>
      applyAppStatePage(collection, part, state, keys, { signal }, host, {
        snapshot: checked,
        patch: checked,
      });
    // It begins again from there.
    if (part.snapshot) complete = false;
    let next: Applied;
    try {
      next = await open(true);
      complete = true;
    } catch (error) {
      if (!isMismatch(error)) throw error;
      // In a change, the SDK compares the hash after all the rest; in a snapshot, before.
      if (part.snapshot) await checkRecords(collection, part.snapshot, keys);
      mismatches++;
      next = await open(false);
    }
    signal.throwIfAborted();
    state = next.state;
    await take({
      mutations: next.mutations,
      isSnapshot: !!part.snapshot,
      records: async () => {
        const records: SyncRecord[] = [...(part.snapshot?.records ?? [])];
        for (const { mutations, externalMutations } of part.patches) {
          records.push(...(mutations ?? []));
          // The SDK brought these too, and kept them to itself.
          if (externalMutations)
            records.push(
              ...(
                await downloadExternalPatch(externalMutations, { signal }, host)
              ).mutations,
            );
        }
        return records;
      },
    });
  };
  // The SDK waits for an answer, and a runtime that stops does not.
  let end = () => {};
  const ended = new Promise<never>((_, reject) => {
    end = () => reject(signal.reason);
  });
  ended.catch(() => {});
  signal.addEventListener('abort', end);
  try {
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      // The SDK's own type for an answer says nothing.
      const question = socket.query(
        {
          tag: 'iq',
          attrs: {
            to: 's.whatsapp.net',
            xmlns: 'w:sync:app:state',
            type: 'set',
          },
          content: [
            {
              tag: 'sync',
              attrs: {},
              content: [
                {
                  tag: 'collection',
                  attrs: {
                    name: collection,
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
      const { [collection]: page } = await extractSyncdPatches(
        reply,
        { signal },
        host,
      );
      if (!page) throw new Error('No collection in the answer');
      const { version } = state;
      if (page.snapshot)
        await apply({ snapshot: page.snapshot, patches: [] }, host);
      for (const patch of page.patches) {
        await apply({ patches: [patch] }, host);
        // Each one takes longer the larger the collection is: messages can come in between.
        await setImmediate();
      }
      if (!page.hasMorePatches) {
        // An answer without any record proves nothing about an account that has some.
        if (!state.version) throw new Error('Nothing in the answer');
        return { state, complete, mismatches };
      }
      if (state.version <= version)
        throw new Error('The answer did not advance');
    }
    throw new Error('Too many pages');
  } finally {
    // The signal lives as long as the runtime, and would keep what was read.
    signal.removeEventListener('abort', end);
  }
}

/** Every record of a snapshot opens with a key of the account, and is the one that was written. */
async function checkRecords(
  collection: WAPatchName,
  snapshot: proto.ISyncdSnapshot,
  keys: Keys,
): Promise<void> {
  const { state } = await decodeSyncdSnapshot(
    collection,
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
