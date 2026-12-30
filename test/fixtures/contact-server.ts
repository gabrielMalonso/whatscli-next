import type { TestContext } from 'node:test';
import { proto } from 'baileys';
import type { BinaryNode, WAPatchCreate } from 'baileys';
import { encrypted, mediaKey } from './media-files.js';
import { collection, NOW } from './sticker-runtime.js';

const COLLECTION = 'critical_unblock_low';

/** A contact of the account, as it is written in the app state. */
export const contact = (
  jid: string,
  action: proto.SyncActionValue.IContactAction | null,
  timestamp = NOW,
): WAPatchCreate => ({
  type: COLLECTION,
  index: ['contact', jid],
  apiVersion: 2,
  operation:
    proto.SyncdMutation.SyncdOperation[action === null ? 'REMOVE' : 'SET'],
  syncAction: { timestamp, contactAction: action ?? {} },
});

/** WhatsApp with the contacts of an account, and what a socket asks it. */
export function contactServer(t: TestContext) {
  const server = collection();
  const asked: { version: number; snapshot: boolean }[] = [];
  const state = {
    /** What becomes of each answer. */
    answer: (node: BinaryNode): unknown => node,
    change: (snapshot: proto.SyncdSnapshot) => snapshot,
    /** Each change comes as a file, as one too large for the answer. */
    apart: false,
    /** What becomes of each file, by where it is. */
    file: (_path: string, bytes: Buffer): Buffer => bytes,
  };
  const files = new Map<string, Buffer>();
  const link = (path: string, bytes: Uint8Array) => {
    files.set(path, Buffer.from(bytes));
    return proto.ExternalBlobReference.fromObject({
      mediaKey,
      directPath: path,
    });
  };
  const patchOf = (version: number) => {
    const patch = proto.SyncdPatch.decode(server.patch(version));
    if (!state.apart) return server.patch(version);
    const { mutations } = patch;
    patch.externalMutations = link(
      `/changes-${version}`,
      proto.SyncdMutations.encode({ mutations }).finish(),
    );
    patch.mutations = [];
    return proto.SyncdPatch.encode(patch).finish();
  };
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const { pathname } = new URL(url);
    const bytes = state.file(pathname, files.get(pathname)!);
    return new Response(new Uint8Array(await encrypted(bytes, 'md-app-state')));
  });
  const query = async (node: BinaryNode) => {
    const [sync] = node.content as BinaryNode[];
    const [wanted] = sync!.content as BinaryNode[];
    const { name, version, return_snapshot } = wanted!.attrs;
    if (name !== COLLECTION || wanted!.content)
      throw new Error('It asks for something else, or changes something');
    const from = Number(version);
    asked.push({ version: from, snapshot: return_snapshot === 'true' });
    const content: BinaryNode[] = [];
    if (!from && server.version) {
      const snapshot = state.change(server.snapshot(server.version));
      content.push({
        tag: 'snapshot',
        attrs: {},
        content: proto.ExternalBlobReference.encode(
          link('/snapshot', proto.SyncdSnapshot.encode(snapshot).finish()),
        ).finish(),
      });
    } else
      content.push({
        tag: 'patches',
        attrs: {},
        content: Array.from({ length: server.version - from }, (_, n) => ({
          tag: 'patch',
          attrs: {},
          content: patchOf(from + n + 1),
        })),
      });
    const answer: BinaryNode = {
      tag: 'collection',
      attrs: { name, version: String(server.version) },
      content,
    };
    return state.answer({
      tag: 'iq',
      attrs: { type: 'result' },
      content: [{ tag: 'sync', attrs: {}, content: [answer] }],
    });
  };
  return {
    server,
    asked,
    state,
    socket: { query, getMediaHost: () => 'mmg.whatsapp.net' },
  };
}
