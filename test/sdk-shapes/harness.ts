import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import makeWASocket, {
  addTransactionCapability,
  Curve,
  decodeBinaryNode,
  encodeWAMessage,
  generateSignalPubKey,
  initAuthCreds,
  proto,
} from 'baileys';
import type {
  AuthenticationCreds,
  BaileysEventMap,
  BinaryNode,
  SignalDataSet,
  SignalDataTypeMap,
  SignalKeyStore,
  UserFacingSocketConfig,
  WASocket,
} from 'baileys';
import { makeLibSignalRepository } from 'baileys/lib/Signal/libsignal.js';
import { pino } from 'pino';

/**
 * Runs the pinned SDK's own socket offline: real stanza decoding, real
 * libsignal decryption, real cleanMessage/upsertMessage/processMessage and
 * app-state code. Only the transport is replaced: outgoing frames are decoded
 * back into stanzas, and the test plays the server and the other devices.
 * Every identity, key and message here is fictional.
 */

// Set SDK_SHAPES_LOG=debug to see the SDK socket log while writing a fixture.
const logger = pino({ level: process.env.SDK_SHAPES_LOG ?? 'silent' });

/** The account: a linked companion device of a fictional number. */
export const ME = { pn: '12025550100', lid: '200000000000100', device: 7 };
/** A fictional contact. */
export const ANA = { pn: '12025550101', lid: '200000000000101' };
export const GROUP = '120363000000000099@g.us';
/** Every stanza time and the mocked clock start here (2026-01-01T00:00:00Z). */
export const T0 = 1767225600;

export const jids = {
  meLid: `${ME.lid}@lid`,
  meDevicePn: `${ME.pn}:${ME.device}@s.whatsapp.net`,
  meDeviceLid: `${ME.lid}:${ME.device}@lid`,
  phonePn: `${ME.pn}@s.whatsapp.net`,
  anaPn: `${ANA.pn}@s.whatsapp.net`,
  anaLid: `${ANA.lid}@lid`,
};

/** Every SDK event a fixture may need, captured after the SDK's own buffering. */
const EVENTS = [
  'messages.upsert',
  'messages.update',
  'messages.reaction',
  'messages.delete',
  'message-receipt.update',
  'messaging-history.set',
  'messaging-history.status',
  'chats.upsert',
  'chats.update',
  'chats.delete',
  'contacts.upsert',
  'contacts.update',
  'lid-mapping.update',
] as const satisfies readonly (keyof BaileysEventMap)[];
/** `onAppState` is the fork's callback; the rest are SDK events. */
type CapturedEvent = (typeof EVENTS)[number] | 'onAppState';
export type Captured = { event: CapturedEvent; data: unknown };

type Store = Record<string, Record<string, unknown>>;

/** The simplest SignalKeyStore: everything in memory. */
function memoryKeys(seed: Store = {}): SignalKeyStore {
  const data: Store = seed;
  return {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) =>
      Object.fromEntries(
        ids
          .map((id) => [id, data[type]?.[id]] as const)
          .filter(([, value]) => value !== undefined),
      ) as { [id: string]: SignalDataTypeMap[T] },
    set: async (values: SignalDataSet) => {
      for (const [type, entries] of Object.entries(values)) {
        const bucket = (data[type] ??= {});
        for (const [id, value] of Object.entries(entries ?? {}))
          if (value == null) delete bucket[id];
          else bucket[id] = value;
      }
    },
  };
}

const transactions = { maxCommitRetries: 1, delayBetweenTriesMs: 1 };

/** Another device (a contact's phone, or the account's own phone) with its own Signal identity. */
export class Device {
  readonly creds = initAuthCreds();
  readonly keys = addTransactionCapability(memoryKeys(), logger, transactions);
  readonly signal = makeLibSignalRepository(
    { creds: this.creds, keys: this.keys },
    logger,
  );
  /** Opens a session to `to` from a prekey bundle, as after a key fetch. */
  async connect(to: string, bundle: Bundle): Promise<void> {
    await this.signal.injectE2ESession({ jid: to, session: bundle });
  }
  /** This device's prekey bundle, as the server hands it to another device. */
  async bundle(): Promise<Bundle> {
    const id = ++this.preKeys;
    const pair = Curve.generateKeyPair();
    await this.keys.set({ 'pre-key': { [id]: pair } });
    return bundleOf(this.creds, id, pair.public);
  }
  private preKeys = 0;
  /** Signal-encrypts a message exactly as the SDK's relay pads it. */
  async encrypt(to: string, message: proto.IMessage) {
    return this.signal.encryptMessage({
      jid: to,
      data: encodeWAMessage(message),
    });
  }
}

export type Bundle = Parameters<
  ReturnType<typeof makeLibSignalRepository>['injectE2ESession']
>[0]['session'];

function bundleOf(
  creds: AuthenticationCreds,
  preKeyId: number,
  preKey: Uint8Array,
): Bundle {
  return {
    registrationId: creds.registrationId,
    identityKey: generateSignalPubKey(creds.signedIdentityKey.public),
    signedPreKey: {
      keyId: creds.signedPreKey.keyId,
      publicKey: generateSignalPubKey(creds.signedPreKey.keyPair.public),
      signature: creds.signedPreKey.signature,
    },
    preKey: { keyId: preKeyId, publicKey: generateSignalPubKey(preKey) },
  };
}

/** Splits the fake transport's bytes into frames and decodes each stanza. */
async function decodeFrames(bytes: Uint8Array): Promise<BinaryNode[]> {
  let data = Buffer.from(bytes);
  // The first frame of a connection carries the WA intro header.
  if (data.subarray(0, 2).toString() === 'WA') data = data.subarray(4);
  const nodes: BinaryNode[] = [];
  while (data.length >= 3) {
    const length = data.readUIntBE(0, 3);
    nodes.push(await decodeBinaryNode(data.subarray(3, 3 + length)));
    data = data.subarray(3 + length);
  }
  return nodes;
}

/** Mocked time advances in these steps while a stanza handler waits. */
const STEP_MS = 250;
/** More mocked time than any wait of the SDK that a fixture needs. */
const MOCKED_MS = 60_000;
/** Real time for a call to end, only spent by one that hangs. */
const REAL_MS = 20_000;
// Taken before any clock is mocked.
const realTimeout = setTimeout;

export type Responder = (
  node: BinaryNode,
) => BinaryNode | undefined | Promise<BinaryNode | undefined>;

export type Sdk = Awaited<ReturnType<typeof offlineSdk>>;

/**
 * Starts the pinned SDK's socket against a fake transport. Time is mocked at
 * T0 so stanza ages, timers and timestamps are deterministic; call close().
 */
export async function offlineSdk(
  onAppState?: UserFacingSocketConfig['onAppState'],
  cachedGroupMetadata?: UserFacingSocketConfig['cachedGroupMetadata'],
) {
  mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: T0 * 1000,
  });
  const creds: AuthenticationCreds = {
    ...initAuthCreds(),
    me: { id: jids.meDevicePn, lid: jids.meDeviceLid, name: 'Fictional Me' },
    registered: true,
  };
  const store: Store = {
    'lid-mapping': {
      [ME.pn]: ME.lid,
      [`${ME.lid}_reverse`]: ME.pn,
      [ANA.pn]: ANA.lid,
      [`${ANA.lid}_reverse`]: ANA.pn,
    },
  };
  const keys = memoryKeys(store);
  const events: Captured[] = [];
  // The CLI runtime's socket options (src/runtime.ts), without a connection.
  const sock: WASocket = makeWASocket({
    auth: { creds, keys },
    logger,
    autoConnect: false,
    markOnlineOnConnect: false,
    emitOwnEvents: false,
    syncFullHistory: false,
    enableRecentMessageCache: false,
    getMessage: async () => undefined,
    ...(cachedGroupMetadata ? { cachedGroupMetadata } : {}),
    onAppState: (data) => {
      events.push({ event: 'onAppState', data });
      onAppState?.(data);
    },
  });
  const sent: BinaryNode[] = [];
  const responders: Responder[] = [];
  const generatedIds = new Set<string>();
  for (const event of EVENTS)
    sock.ev.on(event, (data: unknown) => void events.push({ event, data }));
  const transport = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(bytes: Uint8Array, done?: (error?: Error) => void) {
      void decodeFrames(bytes).then((nodes) => {
        for (const node of nodes) {
          sent.push(node);
          if (node.attrs.id) generatedIds.add(node.attrs.id);
          void reply(node).then((answer) => {
            if (answer) setImmediate(() => void receive(answer));
          });
        }
      });
      done?.();
    },
    close() {
      transport.readyState = 3;
      transport.emit('close');
    },
  });
  (sock.ws as unknown as { socket: unknown }).socket = transport;
  // The socket buffers events from creation until a connection flushes them.
  sock.ev.flush();

  /** The fake server's answer to a stanza the SDK sent, if any. */
  async function reply(node: BinaryNode): Promise<BinaryNode | undefined> {
    for (const responder of responders) {
      const answer = await responder(node);
      if (answer) return answer;
    }
    // The server's empty success for any other query.
    return node.tag === 'iq'
      ? {
          tag: 'iq',
          attrs: { id: node.attrs.id!, type: 'result', from: 's.whatsapp.net' },
        }
      : undefined;
  }

  /** Dispatches a stanza as the socket's frame handler does, awaiting each handler. */
  async function receive(node: BinaryNode): Promise<void> {
    const names = ['frame', `TAG:${node.attrs.id}`];
    const l2 = Array.isArray(node.content) ? (node.content[0]?.tag ?? '') : '';
    for (const [key, value] of Object.entries(node.attrs))
      names.push(
        `CB:${node.tag},${key}:${value},${l2}`,
        `CB:${node.tag},${key}:${value}`,
        `CB:${node.tag},${key}`,
      );
    names.push(`CB:${node.tag},,${l2}`, `CB:${node.tag}`);
    const ws = sock.ws as unknown as EventEmitter;
    await run(async () => {
      for (const name of names)
        await Promise.all(
          ws.listeners(name).map((listener) => listener(node) as unknown),
        );
    }, `<${node.tag}> handler`);
  }

  /** Runs an SDK call, letting mocked time pass while it waits. */
  async function run<T>(
    call: () => Promise<T>,
    label = 'SDK call',
  ): Promise<T> {
    let finished = false;
    const running = call().finally(() => (finished = true));
    running.catch(() => {});
    // The call may wait on an SDK delay: let mocked time pass in small steps. Or on zlib or
    // WebCrypto, whose threads take real time and show nowhere: each step rests for them.
    const start = performance.now();
    for (let waited = 0; ;) {
      await settle();
      if (finished) break;
      if (performance.now() - start > REAL_MS)
        throw new Error(`${label} never finished`);
      await new Promise((resolve) => realTimeout(resolve, 2));
      await settle();
      if (finished) break;
      if (waited > MOCKED_MS) continue;
      mock.timers.tick(STEP_MS);
      waited += STEP_MS;
    }
    const result = await running;
    await settle();
    return result;
  }

  /**
   * Lets detached SDK work (nextTick, immediates, buffered flushes) finish. The disk takes
   * real time, so the SDK is not quiet, and the mocked clock stands still, while it works.
   */
  async function settle(): Promise<void> {
    let quiet = 0;
    let seen = events.length + sent.length;
    while (quiet < 5) {
      await new Promise((resolve) => setImmediate(resolve));
      sock.ev.flush();
      const now = events.length + sent.length;
      const disk = process
        .getActiveResourcesInfo()
        .some((name) => name.startsWith('FSReq'));
      quiet = now === seen && !disk ? quiet + 1 : 0;
      seen = now;
    }
  }

  // Never reuse an ID: libsignal deletes a prekey once a session consumed it.
  let preKeys = 0;
  /** A fresh one-time prekey of this account, as the server hands it out. */
  async function bundle(): Promise<Bundle> {
    const id = ++preKeys;
    const pair = Curve.generateKeyPair();
    await keys.set({ 'pre-key': { [id]: pair } });
    return bundleOf(creds, id, pair.public);
  }

  /** A device with a session to this account, as after it fetched our keys. */
  async function device(address: string): Promise<Device> {
    const peer = new Device();
    await peer.connect(address, await bundle());
    return peer;
  }

  return {
    sock,
    creds,
    keys,
    store,
    sent,
    events,
    generatedIds,
    receive,
    bundle,
    device,
    respond: (responder: Responder) => void responders.push(responder),
    run,
    /** Advances the mocked clock, firing SDK timers that are due. */
    async tick(ms: number) {
      mock.timers.tick(ms);
      await settle();
    },
    async close() {
      try {
        await Promise.race([
          sock.end(undefined),
          new Promise((resolve) => setImmediate(resolve)),
        ]);
      } finally {
        mock.timers.reset();
      }
    },
  };
}

/** An encrypted <message> stanza from a device, as the server relays it. */
export async function stanza(
  from: Device,
  to: string,
  attrs: Record<string, string>,
  message: proto.IMessage,
  options: { count?: number } = {},
): Promise<BinaryNode> {
  const { type, ciphertext } = await from.encrypt(to, message);
  const count = options.count ? { count: String(options.count) } : {};
  return {
    tag: 'message',
    attrs: { t: String(T0), type: 'text', ...attrs },
    content: [
      { tag: 'enc', attrs: { v: '2', type, ...count }, content: ciphertext },
    ],
  };
}
