import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  encodeSyncdPatch,
  generateWAMessage,
  initAuthCreds,
  newLTHashState,
  proto,
} from 'baileys';
import type {
  AnyMessageContent,
  BinaryNode,
  WAMessage,
  WAPatchCreate,
  WASocket,
} from 'baileys';
import { applyAppStatePage } from 'baileys/lib/Utils/app-state.js';
import type { MediaStream } from '../../src/media.js';
import type { recentStickers } from '../../src/sent-stickers.js';
import type { Command } from '../../src/protocol.js';
import { createRuntime } from '../../src/runtime.js';
import type { FavoriteStickers } from '../../src/favorite-stickers.js';
import { Store } from '../../src/store.js';
import { appStateSeam, patchReply } from './app-state.js';
import { encrypted, mediaKey } from './media-files.js';
import { temporary } from '../helpers.js';

export const jid = '12025550101@s.whatsapp.net';
export const NOW = 1_700_000_000_000;
export const hashOf = (file: Buffer) =>
  createHash('sha256').update(file).digest('hex');
const base64Of = (file: Buffer) =>
  createHash('sha256').update(file).digest('base64');

/** What WhatsApp Web writes for a favorite, as it was measured; `path` is where its file is. */
export const favorite = (
  file: Buffer,
  path: string,
  extra: proto.SyncActionValue.IStickerAction = {},
  timestamp = NOW,
): WAPatchCreate => ({
  type: 'regular_low',
  index: ['favoriteSticker', base64Of(file)],
  apiVersion: 7,
  operation: proto.SyncdMutation.SyncdOperation.SET,
  syncAction: {
    timestamp,
    stickerAction: {
      directPath: `/${path}`,
      mediaKey,
      fileEncSha256: createHash('sha256').update(path).digest(),
      mimetype: 'image/webp',
      width: 512,
      height: 512,
      isFavorite: true,
      deviceIdHint: 1,
      ...extra,
    },
  },
});

/** WhatsApp's copy of the collection, encrypted with an invented key of the account. */
export function collection() {
  let keyId = Buffer.from('FICTIONAL-KEY').toString('base64');
  let key = proto.Message.AppStateSyncKeyData.fromObject({
    keyData: Buffer.alloc(32, 9),
    timestamp: 1,
  });
  let state = newLTHashState();
  const patches: proto.SyncdPatch[] = [];
  return {
    keys: { [keyId]: key },
    /** The account writes with another key from now on. */
    useKey(id: string, other: typeof key) {
      [keyId, key] = [id, other];
    },
    get version() {
      return patches.length;
    },
    async add(...changes: WAPatchCreate[]) {
      for (const change of changes) {
        const next = await encodeSyncdPatch(
          change,
          keyId,
          state,
          async () => key,
        );
        next.patch.version = { version: next.state.version };
        state = next.state;
        patches.push(
          proto.SyncdPatch.decode(proto.SyncdPatch.encode(next.patch).finish()),
        );
      }
    },
    /** A change whose writer had another idea of the collection, and declares a hash that is not its own. */
    async addMistaken(change: WAPatchCreate) {
      const { patch } = await encodeSyncdPatch(
        change,
        keyId,
        { ...state, hash: Buffer.alloc(128, 1) },
        async () => key,
      );
      patch.version = { version: state.version + 1 };
      const written = proto.SyncdPatch.encode(patch).finish();
      patches.push(proto.SyncdPatch.decode(written));
      const next = await applyAppStatePage(
        'regular_low',
        { patches: [proto.SyncdPatch.decode(written)] },
        state,
        async () => ({ [keyId]: key }),
        {},
        undefined,
        { patch: false, snapshot: false },
      );
      state = next.state;
    },
    /** The live records up to a version, as WhatsApp gives them to a new device. */
    snapshot(version: number): proto.SyncdSnapshot {
      const records = new Map<string, proto.ISyncdRecord>();
      for (const { mutations } of patches.slice(0, version))
        for (const { operation, record } of mutations) {
          const index = Buffer.from(record!.index!.blob!).toString('hex');
          records.delete(index);
          if (operation !== proto.SyncdMutation.SyncdOperation.REMOVE)
            records.set(index, record!);
        }
      return proto.SyncdSnapshot.fromObject({
        version: { version },
        records: [...records.values()],
        keyId: { id: Buffer.from(keyId, 'base64') },
        mac: patches[version - 1]!.snapshotMac,
      });
    },
    patch: (version: number) =>
      proto.SyncdPatch.encode(patches[version - 1]!).finish(),
  };
}
type Result =
  proto.Message.PeerDataOperationRequestResponseMessage.IPeerDataOperationResult;
const { ResultType } = proto.MediaRetryNotification;
/** The phone sent the sticker up again, and it is now at `path`. */
export const reuploaded = (
  file: Buffer,
  path: string,
  extra: proto.Message.IStickerMessage = {},
): Result => ({
  mediaUploadResult: ResultType.SUCCESS,
  stickerMessage: {
    directPath: `/${path}`,
    mediaKey,
    mimetype: 'image/webp',
    fileSha256: createHash('sha256').update(file).digest(),
    ...extra,
  },
});
type Collection = ReturnType<typeof collection>;

type Favorites = ReturnType<FavoriteStickers['list']>;
type Recent = ReturnType<typeof recentStickers>;

/** A runtime with a fictional socket, files, clock and disk. */
function stickerRuntime(
  options: {
    directory?: string;
    messages?: WAMessage[];
    /** The files that WhatsApp has, by where they are. */
    files?: Record<string, Buffer | number | Promise<Buffer | number>>;
    server?: Collection;
    connect?: boolean;
    allowedJid?: string;
  } = {},
) {
  const directory = options.directory ?? temporary();
  const files = options.files ?? {};
  const server = options.server ?? collection();
  const seed = new Store(directory);
  for (const [id, key] of Object.entries(server.keys))
    seed.set('app-state-sync-key', id, key);
  const creds = initAuthCreds();
  creds.me = { id: '12025550199:39@s.whatsapp.net' };
  if (!options.directory) seed.set('auth', 'creds', creds);
  seed.close();
  const asked: string[] = [];
  const queries: BinaryNode[] = [];
  const sent: proto.IMessage[] = [];
  const reuploads: string[] = [];
  const patches: WAPatchCreate[] = [];
  /** The stickers of each request to the phone, by their hash. */
  const phoned: string[][] = [];
  const appState = appStateSeam();
  const state = {
    now: NOW,
    free: 100 * 1024 ** 3,
    /** Until this version it is a snapshot, and each patch after it is a page. */
    snapshot: undefined as number | undefined,
    answer: undefined as
      ((collection: BinaryNode) => BinaryNode | undefined) | undefined,
    change: (snapshot: proto.SyncdSnapshot) => snapshot,
    changePatch: (patch: proto.SyncdPatch) => patch,
    hold: undefined as Promise<void> | undefined,
    /** What the phone says of each sticker it is asked for; nothing when it is off. */
    phone: ((): Result => ({
      mediaUploadResult: ResultType.NOT_FOUND,
    })) as ((sha256: string) => Result) | undefined,
    /** The SDK refuses to send a request to the phone. */
    unsent: false,
    /** What becomes of an own change, instead of WhatsApp taking it. */
    patched: undefined as ((patch: WAPatchCreate) => unknown) | undefined,
  };
  let blob = Buffer.alloc(0);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(
      input instanceof Request ? input.url : input,
    ).pathname.slice(1);
    if (path === 'snapshot')
      return new Response(
        new Uint8Array(await encrypted(blob, 'md-app-state')),
      );
    asked.push(path);
    const file = (await files[path]) ?? 404;
    return typeof file === 'number'
      ? new Response(null, { status: file })
      : new Response(
          new Uint8Array(
            await encrypted(
              file,
              path.startsWith('audio-')
                ? 'audio'
                : path.startsWith('changes-')
                  ? 'md-app-state'
                  : 'sticker',
            ),
          ),
        );
  };
  const query = async (node: BinaryNode) => {
    queries.push(node);
    await state.hold;
    const [sync] = node.content as BinaryNode[];
    const [wanted] = sync!.content as BinaryNode[];
    assert.equal(wanted!.attrs.name, 'regular_low');
    // Asking brings nothing with it, so nothing can change.
    assert.equal(wanted!.content, undefined);
    const from = Number(wanted!.attrs.version);
    const upTo = state.snapshot ?? server.version;
    const content: BinaryNode[] = [];
    let version = from + 1;
    if (!from) {
      assert.equal(wanted!.attrs.return_snapshot, 'true');
      version = upTo;
      blob = Buffer.from(
        proto.SyncdSnapshot.encode(
          state.change(server.snapshot(upTo)),
        ).finish(),
      );
      content.push({
        tag: 'snapshot',
        attrs: {},
        content: proto.ExternalBlobReference.encode({
          mediaKey,
          directPath: '/snapshot',
        }).finish(),
      });
    } else
      content.push({
        tag: 'patches',
        attrs: {},
        content: [
          {
            tag: 'patch',
            attrs: {},
            content: proto.SyncdPatch.encode(
              state.changePatch(proto.SyncdPatch.decode(server.patch(version))),
            ).finish(),
          },
        ],
      });
    const answer: BinaryNode = {
      tag: 'collection',
      attrs: {
        name: 'regular_low',
        version: String(version),
        has_more_patches: String(version < server.version),
      },
      content,
    };
    return {
      tag: 'iq',
      attrs: { type: 'result' },
      content: [
        {
          tag: 'sync',
          attrs: {},
          content: [state.answer?.(answer) ?? answer],
        },
      ],
    };
  };
  const later = new Set<{ at: number; callback: () => void }>();
  const events = new EventEmitter();
  const live = createRuntime(
    {
      dataDir: directory,
      connect: options.connect ?? true,
      ...(options.allowedJid ? { allowedJid: options.allowedJid } : {}),
      keepMedia: {
        now: () => state.now,
        freeBytes: () => state.free,
        schedule(callback, wait) {
          if (wait <= 1000) {
            const timer = setTimeout(callback, 1);
            return () => clearTimeout(timer);
          }
          const entry = { at: state.now + wait, callback };
          later.add(entry);
          return () => later.delete(entry);
        },
      },
    },
    (config) => {
      appState.connect(config);
      return {
        ev: events,
        ws: { isClosed: true },
        query,
        appPatch: async (patch: WAPatchCreate) => {
          patches.push(patch);
          if (state.patched) return state.patched(patch);
          await server.add(patch);
          appState.reply(patch, server.version, patchReply(server.version));
        },
        getMediaHost: () => 'mmg.whatsapp.net',
        sendPeerDataOperationMessage: async (
          request: proto.Message.IPeerDataOperationRequestMessage,
        ) => {
          if (state.unsent) throw new Error('Connection Closed');
          const hashes = request.requestStickerReupload!.map(({ fileSha256 }) =>
            Buffer.from(fileSha256!, 'base64').toString('hex'),
          );
          const id = `ASKED-${phoned.push(hashes)}`;
          const { phone } = state;
          if (phone)
            setTimeout(() => answerPhone(id, hashes.map(phone)), 1).unref();
          return id;
        },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
        waUploadToServer: async () => ({
          mediaUrl: 'https://mmg.whatsapp.net/up',
          directPath: '/up',
        }),
        executeUSyncQuery: async () => ({ list: [], sideList: [] }),
        sendMessage: async (
          to: string,
          content: AnyMessageContent,
          options: { messageId: string },
        ) => {
          const message = await generateWAMessage(to, content, {
            userJid: '12025550199@s.whatsapp.net',
            upload: async () =>
              assert.fail('The runtime brings its own upload'),
            ...options,
          });
          sent.push(message.message!);
          return message;
        },
        updateMediaMessage: async (item: WAMessage) => {
          reuploads.push(item.key.id!);
          const { stickerMessage } = item.message!;
          return {
            ...item,
            message: {
              stickerMessage: { ...stickerMessage, directPath: '/again' },
            },
          };
        },
      } as unknown as WASocket; // Deliberately partial SDK boundary.
    },
  );
  /** The phone's answer to a request, which the SDK passes on as a message. */
  const answerPhone = (
    stanzaId: string,
    results: Result[],
    fromMe = true,
    beside: WAMessage[] = [],
  ) =>
    events.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            remoteJid: fromMe ? '12025550199@s.whatsapp.net' : jid,
            id: `ANSWER-${stanzaId}`,
            fromMe,
          },
          messageTimestamp: NOW / 1000,
          message: proto.Message.decode(
            proto.Message.encode({
              protocolMessage: {
                type: proto.Message.ProtocolMessage.Type
                  .PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
                peerDataOperationRequestResponseMessage: {
                  peerDataOperationRequestType:
                    proto.Message.PeerDataOperationRequestType.UPLOAD_STICKER,
                  stanzaId,
                  peerDataOperationResult: results,
                },
              },
            }).finish(),
          ),
        },
        ...beside,
      ],
    });
  live.start();
  if (options.connect !== false) {
    events.emit('connection.update', { connection: 'open' });
    if (options.messages)
      events.emit('messages.upsert', {
        type: 'notify',
        messages: options.messages,
      });
    events.emit('connection.update', { receivedPendingNotifications: true });
  }
  const list = async (name: 'favorites' | 'recent', limit = 200) =>
    live.execute({ command: 'stickers', list: name, limit });
  const favorites = async (limit?: number) =>
    (await list('favorites', limit)) as Favorites;
  return {
    directory,
    files,
    server,
    state,
    asked,
    queries,
    sent,
    reuploads,
    patches,
    phoned,
    answerPhone,
    /** An answer of WhatsApp to an own change. */
    answer: appState.reply,
    events,
    execute: (command: Command) => live.execute(command),
    favorites,
    recent: async (limit?: number) => (await list('recent', limit)) as Recent,
    /** Until the answer satisfies this. */
    async until(done: (answer: Favorites) => boolean): Promise<Favorites> {
      let answer = await favorites();
      for (let turn = 0; turn < 500 && !done(answer); turn++) {
        await delay(5);
        answer = await favorites();
      }
      assert.ok(done(answer), JSON.stringify(answer));
      return answer;
    },
    /** Another device changed something, and the SDK tells of it as it does. */
    notify: (version: number, ...changes: WAPatchCreate[]) =>
      appState.notify({
        kind: 'sync',
        collection: changes[0]!.type,
        version,
        initialSync: false,
        mutations: changes.map(({ index, syncAction, operation }) => ({
          index,
          operation,
          syncAction: { value: syncAction },
        })),
      }),
    journal: async () =>
      (
        (await live.execute({
          command: 'events',
          after: 0,
          kind: 'stickers',
        })) as { data: Record<string, unknown> }[]
      ).map(({ data }) => data),
    /** Something started now to wait for this long. */
    waits: (ms: number) => [...later].some(({ at }) => at === state.now + ms),
    advance(ms: number) {
      state.now += ms;
      for (const entry of [...later])
        if (entry.at <= state.now) {
          later.delete(entry);
          entry.callback();
        }
    },
    close: async () => {
      await live.close();
      globalThis.fetch = realFetch;
    },
  };
}

/** The runtime of one test, which closes it. */
export function running(
  t: TestContext,
  options: Parameters<typeof stickerRuntime>[0] = {},
) {
  const runtime = stickerRuntime(options);
  t.after(runtime.close);
  return runtime;
}

export const hello: WAMessage = {
  key: { remoteJid: jid, id: 'hello', fromMe: false },
  messageTimestamp: NOW / 1000,
  message: { conversation: 'Hello' },
};
/** The bytes of a download. */
export const read = async (stream: unknown) => {
  const chunks: Buffer[] = [];
  for await (const part of (stream as MediaStream).chunks()) chunks.push(part);
  return Buffer.concat(chunks);
};
/** The favorites were read, and none is on its way. */
export const whole = ({ known, coming }: { known: boolean; coming: number }) =>
  known && !coming;

/** The second file of a sticker, as a message and a favorite have it; `path` begins with `audio-`. */
export const soundOf = (
  file: Buffer,
  path: string,
  seconds?: number,
): proto.Message.IAudioMessage & proto.IStickerAudio => ({
  url: `https://mmg.whatsapp.net/${path}`,
  directPath: `/${path}`,
  mimetype: 'audio/ogg; codecs=opus',
  mediaKey,
  fileSha256: createHash('sha256').update(file).digest(),
  fileEncSha256: createHash('sha256').update(path).digest(),
  fileLength: file.length,
  ...(seconds ? { seconds } : {}),
});

/** A sticker message, as another device of the account or a person sent it. */
export const stickerMessage = (
  id: string,
  file: Buffer,
  at: number,
  extra: proto.Message.IStickerMessage = {},
  fromMe = true,
): WAMessage => ({
  key: { remoteJid: jid, id, fromMe },
  messageTimestamp: NOW / 1000 + at,
  message: proto.Message.fromObject({
    stickerMessage: {
      url: `https://mmg.whatsapp.net/${id}`,
      directPath: `/${id}`,
      mimetype: 'image/webp',
      mediaKey,
      fileSha256: createHash('sha256').update(file).digest(),
      fileEncSha256: createHash('sha256').update(id).digest(),
      fileLength: file.length,
      width: 512,
      height: 512,
      ...extra,
    },
  }),
});
