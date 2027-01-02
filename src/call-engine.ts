import type { BinaryNode, CallStanzaHandler, WASocket } from 'baileys';
import type { CallManager, RelayDialer } from 'baileys-voip';
import pino from 'pino';
import { CommandError } from './errors.js';

/** The engine waits 10 s by default, and nothing stops a dial: it also holds the end of the process. */
const DIAL_TIMEOUT_MS = 5000;

export type CallEngine = {
  manager: CallManager;
  /** Gives it one `<call>` stanza, and answers who confirms it. */
  receive: CallStanzaHandler;
  /** From here on nothing of it leaves by the socket, and it has no call. */
  close: () => void;
};

type Options = {
  /** An offer is about to leave, and does not if this throws. */
  beforeOffer: (callId: string) => void;
  /** Only tests have another. */
  dialRelay?: RelayDialer | undefined;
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
  { beforeOffer, dialRelay }: Options,
): Promise<CallEngine> {
  let manager: CallManager | undefined;
  let receive: CallStanzaHandler | undefined;
  let isClosed = false;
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
    sendNode: async (node: BinaryNode) => {
      if (isClosed) throw new Error('This engine of calls is closed');
      const id = offeredIn(node);
      if (id !== undefined) beforeOffer(id);
      return sock.sendNode(node);
    },
    signalRepository: {
      ...sock.signalRepository,
      migrateSession: async () => ({ migrated: 0, skipped: 0, total: 0 }),
      lidMapping,
    },
  };
  try {
    // The engine itself asks for it only inside a call, when it is late to refuse one.
    await import('node-datachannel');
    const { createCallManager, createNodeDatachannelDialer } =
      await import('baileys-voip');
    const made = createCallManager(view, {
      dialRelay:
        dialRelay ??
        createNodeDatachannelDialer({ timeoutMs: DIAL_TIMEOUT_MS }),
    });
    manager = made;
    // Without a listener it would be thrown. What fails as it loads is told by the refusal.
    manager.on('error', ignore);
    // Not public, and there is no other way to know that the WebAssembly loaded.
    await manager['ready'];
    return {
      manager,
      receive: async (node) => (await receive?.(node)) ?? { ack: 'baileys' },
      close: () => {
        isClosed = true;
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

/** The ID of the call that a stanza offers. */
function offeredIn({ tag, content }: BinaryNode): string | undefined {
  if (tag !== 'call' || !Array.isArray(content)) return undefined;
  const offer = content.find((child) => child.tag === 'offer');
  return offer && (offer.attrs['call-id'] ?? '');
}

const ignore = (): void => {};
