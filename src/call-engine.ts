import { encodeBinaryNode } from 'baileys';
import type { BinaryNode, CallStanzaHandler, WASocket } from 'baileys';
import type {
  Call,
  CallManager,
  IncomingCall,
  RelayDialer,
} from 'baileys-voip';
import pino from 'pino';
import { openServers, publicOnly, relayIn, withOnly } from './call-servers.js';
import type { CallServers } from './call-servers.js';
import { CommandError } from './errors.js';

/** The engine waits 10 s by default, and nothing stops a dial. One that works takes 0.1 s. */
const DIAL_TIMEOUT_MS = 3000;
/** What the engine says of itself as it answers by voice (`CAPABILITY_PREACCEPT`, whatsapp-rust). */
const CAPABILITY = Uint8Array.of(0x01, 0x05, 0xf7, 0x09, 0xe0, 0xbb, 0x07);
/** What the engine tells of a server that came without its latency. */
const LATENCY_MS = 40;

export type CallEngine = {
  manager: CallManager;
  /** Gives it one `<call>` stanza, and answers who confirms it. */
  receive: CallStanzaHandler;
  /**
   * Tells who calls that it rings here. With `isNext` it also connects to the servers of the call,
   * unless another has its own already.
   */
  ring: (call: IncomingCall, isNext: boolean) => void;
  /** Answers by a server that is open. Fails, and tells who calls, if the call is forgotten first. */
  answer: (call: IncomingCall) => Promise<Call>;
  /** Leaves the servers of the calls that ring. They can still be answered. */
  rest: () => void;
  /** A call that is over, or is to be: what is open or being opened for it closes. */
  forget: (callId: string) => void;
  /** From here on nothing of it leaves by the socket, and it has no call. */
  close: () => void;
};

/** What is kept of a call until it is over. */
type Kept = {
  /** As it came, for a received call. */
  offer?: BinaryNode;
  servers?: CallServers | undefined;
  /** What was already told to who calls. */
  told?: BinaryNode;
};

type Options = {
  /** An offer is about to leave, and does not if this throws. */
  beforeOffer: (callId: string) => void;
  /** Only tests have another. */
  dialRelay?: RelayDialer | undefined;
  /** Only tests have a media server in this computer. */
  isServerHere?: true;
};

/**
 * Loads the engine of calls and joins it to one socket: the only module that knows `baileys-voip`.
 * It gets a view of the socket, where it can neither take the place of who handles the `<call>`
 * stanzas nor teach the SDK whose number is whose, and where no offer leaves by surprise. The view
 * keeps the getters of the socket as they are now; the engine uses none of them.
 *
 * Nothing of it is loaded before this. Where its native file or its WebAssembly does not load, this
 * refuses with the reason `calls-unavailable`.
 */
export async function createCallEngine(
  sock: WASocket,
  { beforeOffer, dialRelay, isServerHere }: Options,
): Promise<CallEngine> {
  let manager: CallManager | undefined;
  let receive: CallStanzaHandler | undefined;
  let isClosed = false;
  let dial: RelayDialer;
  const kept = new Map<string, Kept>();
  /** By the event of their confirmation, the calls whose offers left. */
  const offered = new Map<string, string>();
  /** The call whose offer is given to the engine again, and confirmed to nobody. */
  let repeated: string | undefined;
  /** It would take the `caller_pn` of an offer as proof of who the caller is. */
  const lidMapping = Object.create(sock.signalRepository.lidMapping, {
    storeLIDPNMappings: { value: async () => {} },
  }) as WASocket['signalRepository']['lidMapping'];
  const view: WASocket = {
    ...sock,
    // Its log has numbers and stanzas, and so can its errors.
    logger: pino({ level: 'silent' }),
    onUnexpectedError: ignore,
    setCallStanzaHandler: (handler: CallStanzaHandler | undefined) => {
      receive = handler;
    },
    ws: heldBack(sock.ws, offered, chooseFor),
    sendNode: async (node: BinaryNode) => {
      if (isClosed) throw new Error('This engine of calls is closed');
      const id = offeredIn(node);
      if (id !== undefined) {
        beforeOffer(id);
        offered.set(`TAG:${node.attrs.id}`, id);
        kept.set(id, {});
      }
      if (wasTold(node)) return;
      return sock.sendNode(node);
    },
    signalRepository: {
      ...sock.signalRepository,
      migrateSession: async () => ({ migrated: 0, skipped: 0, total: 0 }),
      lidMapping,
    },
  };

  /** The engine sends these again as it answers: who calls needs each one once. */
  function wasTold({ tag, content }: BinaryNode): boolean {
    const [action] = Array.isArray(content) ? content : [];
    const id = action?.attrs['call-id'];
    if (!action || !id) return false;
    if (tag === 'receipt') return id === repeated;
    const told = action.tag === 'preaccept' && kept.get(id)?.told;
    return !!told && encoded(told).equals(encoded(action));
  }
  function tell(offer: BinaryNode, tag: string, content: BinaryNode[]) {
    const { 'call-id': id, 'call-creator': creator } = offerOf(offer)!.attrs;
    const action = {
      tag,
      attrs: { 'call-id': id!, 'call-creator': creator! },
      content,
    };
    const attrs = { to: offer.attrs.from!, id: sock.generateMessageTag() };
    void view.sendNode({ tag: 'call', attrs, content: [action] }).catch(ignore);
    return action;
  }
  function connect(
    id: string,
    call: Kept,
    relay: BinaryNode | undefined,
  ): void {
    const { offer } = call;
    if (!relay || isClosed) return;
    call.servers = openServers(
      relay,
      dial,
      (server) => {
        // Of a call made here, the engine says it.
        if (offer) tell(offer, 'relaylatency', [latencyOf(server)]);
      },
      () => forget(id),
    );
  }
  /** The confirmation of an offer, with only the server that was chosen. */
  async function chooseFor(id: string, ack: BinaryNode) {
    const call = kept.get(id);
    if (!call) return undefined;
    connect(id, call, relayIn(ack));
    const server = await call.servers?.choose();
    if (kept.get(id) !== call) return undefined;
    return server ? withOnly(ack, server) : ack;
  }
  function forget(id: string): void {
    kept.get(id)?.servers?.close();
    kept.delete(id);
  }

  try {
    // The engine itself asks for it only inside a call, when it is late to refuse one.
    await import('node-datachannel');
    const { createCallManager, createNodeDatachannelDialer } =
      await import('baileys-voip');
    const real = createNodeDatachannelDialer({ timeoutMs: DIAL_TIMEOUT_MS });
    dial = dialRelay ?? (isServerHere ? real : publicOnly(real));
    const made = createCallManager(view, {
      dialRelay(endpoint, events) {
        for (const { servers } of kept.values()) {
          const taken = servers?.take(endpoint, events);
          if (taken) return taken;
        }
        // Given up as its answer left: nothing could stop this dial.
        if (!kept.size) return Promise.reject(new Error('This call is over'));
        return dial(endpoint, events);
      },
    });
    manager = made;
    // Without a listener it would be thrown. What fails as it loads is told by the refusal.
    manager.on('error', ignore);
    // Not public, and there is no other way to know that the WebAssembly loaded.
    await manager['ready'];
    return {
      manager,
      async receive(node) {
        const id = offeredIn(node);
        // Offered again, it is the same call, with the servers that it has.
        const isNew = id !== undefined && !kept.has(id);
        if (isNew) kept.set(id, { offer: node });
        const decision = await receive?.(node);
        if (isNew && !made.ringing.has(id)) forget(id);
        return decision ?? { ack: 'baileys' };
      },
      ring({ id }, isNext) {
        const call = kept.get(id);
        if (!call?.offer) return;
        call.told ??= tell(call.offer, 'preaccept', [
          { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
          { tag: 'encopt', attrs: { keygen: '2' } },
          { tag: 'capability', attrs: { ver: '1' }, content: CAPABILITY },
        ]);
        const isAnother = [...kept.values()].some(({ servers }) => servers);
        if (isNext && !isAnother) connect(id, call, relayIn(call.offer));
      },
      async answer(incoming) {
        const { id } = incoming;
        const call = kept.get(id);
        if (!call?.offer) return incoming.accept();
        if (!call.servers) connect(id, call, relayIn(call.offer));
        const server = await call.servers?.choose();
        if (server && kept.get(id) === call) {
          // It takes the server from the offer, and this is how WhatsApp itself would change it.
          repeated = id;
          try {
            await receive?.(withOnly(call.offer, server));
          } finally {
            repeated = undefined;
          }
        }
        const ringing = made.ringing.get(id);
        if (kept.get(id) !== call) {
          await ringing?.reject();
          throw new Error('This call was given up before the answer left');
        }
        return (ringing ?? incoming).accept();
      },
      rest() {
        for (const call of kept.values()) {
          if (!call.offer) continue;
          call.servers?.close();
          call.servers = undefined;
        }
      },
      forget,
      close: () => {
        isClosed = true;
        for (const id of [...kept.keys()]) forget(id);
        void made.destroy().catch(ignore);
      },
    };
  } catch (cause) {
    isClosed = true;
    void manager?.destroy().catch(ignore);
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Calls are unavailable here: their engine did not load',
      { cause, details: { reason: 'calls-unavailable' } },
    );
  }
}

function offerOf({ tag, content }: BinaryNode): BinaryNode | undefined {
  if (tag !== 'call' || !Array.isArray(content)) return undefined;
  return content.find((child) => child.tag === 'offer');
}
/** The ID of the call that a stanza offers. */
function offeredIn(node: BinaryNode): string | undefined {
  const offer = offerOf(node);
  return offer && (offer.attrs['call-id'] ?? '');
}

/** What a stanza says inside, to compare. */
const encoded = ({ content }: BinaryNode): Buffer =>
  encodeBinaryNode({ tag: 'call', attrs: {}, content: content ?? [] });

/** As the engine tells the other side of its server, in a call that it makes. */
const latencyOf = ({ attrs, content }: BinaryNode): BinaryNode => ({
  tag: 'te',
  attrs: {
    latency: String(0x2000000 + (Number(attrs.c2r_rtt) || LATENCY_MS)),
    relay_name: attrs.relay_name ?? '',
  },
  content: content ?? [],
});

/**
 * The events of a socket, where the confirmation of an offer, which brings the servers of the call,
 * reaches the engine only after `choose`, and only if it still waits for it.
 */
function heldBack(
  ws: WASocket['ws'],
  offered: Map<string, string>,
  choose: (id: string, ack: BinaryNode) => Promise<BinaryNode | undefined>,
): WASocket['ws'] {
  type Listener = (...args: unknown[]) => void;
  const held = new Map<Listener, Listener>();
  return Object.create(ws, {
    on: {
      value(event: string, listener: Listener) {
        // The engine listens before its offer leaves.
        const first = (...args: unknown[]) => {
          const id = offered.get(event);
          const ack = args[0] as BinaryNode;
          if (id === undefined || ack.tag !== 'ack' || !relayIn(ack))
            return listener(...args);
          void choose(id, ack).then((chosen) => {
            if (chosen && held.has(listener)) listener(chosen);
          }, ignore);
        };
        held.set(listener, first);
        return ws.on(event, first);
      },
    },
    off: {
      value(event: string, listener: Listener) {
        const first = held.get(listener);
        held.delete(listener);
        offered.delete(event);
        return ws.off(event, first ?? listener);
      },
    },
  }) as WASocket['ws'];
}

const ignore = (): void => {};
