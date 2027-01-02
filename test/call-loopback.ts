/**
 * Two engines of calls joined with no network but this computer's own: what one socket sends, the
 * other receives, and the media goes through a small UDP server.
 *
 * Adapted from `packages/voip/test/loopback.ts` of Baileys, which joins the engines under their
 * managers; here they are whole, each on an invented socket.
 *
 * MIT License, Copyright (c) 2026 Rajeh Taher/WhiskeySockets
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 * NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import type { Socket } from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { BinaryNode, CallStanzaHandler, WASocket } from 'baileys';
import type {
  Call,
  CallManager,
  IncomingCall,
  RelayDialer,
} from 'baileys-voip';
import { createCallEngine } from '../src/call-engine.js';

/** One frame of the engine: 60 ms of 16-bit sound, one channel, 16 kHz. */
const SAMPLES = 960;
const RATE = 16_000;

const childrenOf = ({ content }: BinaryNode) =>
  Array.isArray(content) ? content : [];
const childOf = (node: BinaryNode | undefined, tag: string) =>
  node && childrenOf(node).find((child) => child.tag === tag);

export type Side = {
  lid: string;
  pn: string;
  sock: WASocket;
  /** What WhatsApp would hand to this side. */
  receive: (node: BinaryNode) => void;
  hasHandler: () => boolean;
  /** Who confirmed each stanza of a call, by its tag. */
  confirmed: [string, string][];
  /** What the SDK was told of whose a number is. */
  learned: unknown[];
};

/** An invented socket: no connection, no storage, and the keys of the call go as they are. */
export function callSocket(
  user: string,
  sent: (node: BinaryNode) => unknown = () => undefined,
): Side {
  const lid = `90000000000${user}:1@lid`;
  const pn = `1202555${user}@s.whatsapp.net`;
  const ws = Object.assign(new EventEmitter(), {
    isOpen: true,
    isClosed: true,
  });
  const ev = new EventEmitter();
  const confirmed: Side['confirmed'] = [];
  let handler: CallStanzaHandler | undefined;
  let requests = 0;
  const unused = () => assert.fail('The log of the engine must stay unused');
  const learned: unknown[] = [];
  const learn = async (...pair: unknown[]) => void learned.push(pair);
  const sock = {
    ws,
    ev,
    logger: {
      level: 'trace',
      child: unused,
      ...{ trace: unused, debug: unused, info: unused },
      ...{ warn: unused, error: unused },
    },
    authState: {
      creds: { me: { id: pn.replace('@', ':1@'), lid } },
      keys: { get: async () => ({}) },
    },
    signalRepository: {
      lidMapping: {
        getPNForLID: async () => null,
        getLIDForPN: async () => null,
        storeLIDPNMappings: learn,
      },
      migrateSession: learn,
      encryptMessage: async ({ data }: { data: Uint8Array }) => ({
        type: 'msg',
        ciphertext: Uint8Array.from(data),
      }),
      decryptMessage: async ({ ciphertext }: { ciphertext: Uint8Array }) =>
        Uint8Array.from(ciphertext),
    },
    getStatus: () => 'open',
    generateMessageTag: () => `${user}-${++requests}`,
    getUSyncDevices: async (users: string[]) =>
      users.map((jid) => ({ jid: jid.replace('@', ':1@') })),
    assertSessions: async () => true,
    onUnexpectedError: (error: Error) => assert.fail(error),
    setCallStanzaHandler: (next?: CallStanzaHandler) => (handler = next),
    sendNode: async (node: BinaryNode) => sent(node),
    end: () => {
      ws.isOpen = false;
      ev.emit('connection.update', { connection: 'close' });
    },
  };
  return {
    lid,
    pn,
    sock: sock as unknown as WASocket,
    // As the SDK: the handler first, then who listens, and the confirmation when the handler says.
    receive: (node) => {
      if (node.tag === 'ack') return void ws.emit(`TAG:${node.attrs.id}`, node);
      const decided = Promise.resolve(handler?.(node));
      const tag = childrenOf(node)[0]!.tag;
      void decided.then((by) => confirmed.push([tag, by?.ack ?? 'baileys']));
      ws.emit('CB:call', node);
    },
    confirmed,
    learned,
    hasHandler: () => handler !== undefined,
  };
}

/** As many as WhatsApp offers. Each knows only its own token. */
const SERVERS = 3;
const tokenOf = (server: number) => Buffer.from([0xaa, 0xbb, 0xcc, server]);

/** Plays the media servers of WhatsApp: confirm who asks for a place, and pass on the rest. */
async function mediaServers() {
  const sockets = Array.from({ length: SERVERS }, () => createSocket('udp4'));
  const ends = new Map<number, { address: string; by: Socket }>();
  const received: Buffer[] = [];
  /** The server of each confirmed request for a place. */
  const allocations: number[] = [];
  /** Those that answer nothing. */
  const mute = new Set<number>();
  sockets.forEach((by, server) =>
    by.on('message', (message, { address, port }) => {
      received.push(message);
      if (mute.has(server)) return;
      ends.set(port, { address, by });
      // The magic cookie of STUN, whose types are a ping of WhatsApp, an allocation and a binding.
      if (message.length >= 20 && message.readUInt32BE(4) === 0x2112a442) {
        const asked = message.readUInt16BE(0);
        if (asked === 0x0003) {
          if (!message.includes(tokenOf(server))) return;
          allocations.push(server);
        }
        const answer = Buffer.alloc(20);
        answer.writeUInt16BE(
          asked === 0x0003 ? 0x0103 : asked === 0x0801 ? 0x0802 : 0x0101,
        );
        message.copy(answer, 4, 4, 20);
        by.send(answer, port, address);
        return;
      }
      for (const [other, end] of ends)
        if (other !== port) end.by.send(message, other, end.address);
    }),
  );
  for (const socket of sockets) {
    socket.bind(0, '127.0.0.1');
    await once(socket, 'listening');
  }
  return {
    ports: sockets.map((socket) => socket.address().port),
    received,
    allocations,
    mute,
    close: () => sockets.forEach((socket) => socket.close()),
  };
}

/** What WhatsApp says of its media servers, as it confirms an offer: here, those above. */
export const relayNode = (
  ports: number[],
  ip = [127, 0, 0, 1],
): BinaryNode => ({
  tag: 'relay',
  attrs: {},
  content: [
    {
      tag: 'key',
      attrs: {},
      content: Buffer.from(
        Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'),
      ),
    },
    { tag: 'warp_mi_tag_len', attrs: {}, content: Buffer.from('4') },
    ...ports.map((_, server) => ({
      tag: 'token',
      attrs: { id: String(server) },
      content: tokenOf(server),
    })),
    ...ports.map((port, server) => ({
      tag: 'te2',
      attrs: {
        relay_id: String(server),
        relay_name: `server-${server}`,
        token_id: String(server),
      },
      content: Buffer.from([...ip, port >> 8, port & 0xff]),
    })),
  ],
});

/** Plain UDP in place of ICE, DTLS and SCTP, which only a server of WhatsApp can answer. */
export const plainDialer: RelayDialer = async (
  { ip, port },
  { onPacket, onClose },
) => {
  const socket = createSocket('udp4');
  socket.on('message', onPacket);
  socket.on('close', () => onClose());
  socket.connect(port, ip);
  await once(socket, 'connect');
  let open = true;
  return {
    send: (packet) => {
      if (open) socket.send(packet);
    },
    close: () => {
      if (open) socket.close();
      open = false;
    },
  };
};

/** Dials as `plainDialer`, and tells what was dialed and what is open. */
export function watchedDialer() {
  const open = new Map<symbol, { port: number; fall: () => void }>();
  /** Ports that never open, until they are released. */
  const silent = new Map<number, Promise<unknown>>();
  const dialed: number[] = [];
  const dial: RelayDialer = async (endpoint, events) => {
    const { port } = endpoint;
    dialed.push(port);
    await silent.get(port);
    const one = Symbol();
    const channel = await plainDialer(endpoint, {
      onPacket: events.onPacket,
      onClose: () => {
        open.delete(one);
        events.onClose();
      },
    });
    open.set(one, { port, fall: channel.close });
    return channel;
  };
  return {
    dial,
    dialed,
    silent,
    /** The ports that are open now. */
    open: () => [...open.values()].map(({ port }) => port),
    fall(port: number) {
      for (const one of open.values()) if (one.port === port) one.fall();
    },
  };
}

/** What WhatsApp would do between two sockets, which can be changed for new ones. */
export async function callNetwork() {
  const server = await mediaServers();
  const relay = relayNode(server.ports);
  const sides = {} as { caller: Side; answerer: Side };
  /** Every stanza of a call, by who sent it. */
  const stanzas: { from: string; tag: string }[] = [];
  function side(user: string, other: () => Side, hook?: Hook): Side {
    const own: Side = callSocket(user, async (node) => {
      const [action] = childrenOf(node);
      if (node.tag !== 'call' || !action) return;
      await hook?.(action);
      stanzas.push({ from: user, tag: action.tag });
      const offer = childOf(node, 'offer');
      own.receive({
        tag: 'ack',
        attrs: {
          id: node.attrs.id!,
          class: 'call',
          ...(offer && { type: 'offer' }),
        },
        ...(offer && { content: [relay] }),
      });
      const attrs = {
        from: own.lid,
        id: node.attrs.id!,
        t: String(Math.floor(Date.now() / 1000)),
      };
      if (!offer) return other().receive({ ...node, attrs });
      // Each device gets only its own key.
      const mine = childOf(childOf(offer, 'destination'), 'to');
      const content = [
        ...childrenOf(offer).filter(({ tag }) => tag !== 'destination'),
        ...(mine ? childrenOf(mine) : []),
      ];
      const told = { ...offer.attrs, caller_pn: own.pn };
      other().receive({
        ...node,
        attrs,
        content: [{ ...offer, attrs: told, content }, relay],
      });
    });
    return own;
  }
  const network = {
    sides,
    stanzas,
    /** Every packet that the media server got. */
    packets: server.received,
    ports: server.ports,
    allocations: server.allocations,
    mute: server.mute,
    close: () => server.close(),
    /** A new connection of one side; `hook` sees what it sends before WhatsApp does. */
    connect(who: keyof typeof sides, hook?: Hook): Side {
      const [user, other] =
        who === 'caller'
          ? ['0101', () => sides.answerer]
          : ['0102', () => sides.caller];
      return (sides[who] = side(user as string, other as () => Side, hook));
    },
  };
  network.connect('caller');
  network.connect('answerer');
  return network;
}
type Hook = (action: BinaryNode) => unknown;

/** An engine alone on a side, as the phone of the other person. */
export async function engineOn(
  { sock }: Side,
  dialing: 'plain' | 'as in real use' = 'plain',
  create = createCallEngine,
): Promise<CallManager> {
  const { manager, receive, close } = await create(sock, {
    beforeOffer: () => {},
    ...(dialing === 'plain'
      ? { dialRelay: plainDialer }
      : { isServerHere: true as const }),
  });
  sock.setCallStanzaHandler(receive);
  const destroy = manager.destroy.bind(manager);
  manager.destroy = async () => {
    manager.destroy = destroy;
    await destroy();
    close();
  };
  return manager;
}

/** Two engines made by `create`, each on its socket. */
export async function callPair(
  create: typeof createCallEngine,
  dialing: 'plain' | 'as in real use' = 'plain',
) {
  const network = await callNetwork();
  const { caller, answerer } = network.sides;
  const calling = await engineOn(caller, dialing, create);
  const answering = await engineOn(answerer, dialing, create);
  const managers = [calling, answering];
  const errors: unknown[] = [];
  for (const manager of managers)
    manager.on('error', (error) => errors.push(error));
  const peer = answerer.lid.replace(':1@', '@');
  return {
    /** What the engines said of errors. */
    errors,
    packets: network.packets,
    place: () => calling.place(peer),
    /** Calls and answers, and returns both ends of the call. */
    async connect(): Promise<[Call, Call]> {
      const incoming = once(answering, 'incoming') as Promise<[IncomingCall]>;
      const out = await calling.place(peer);
      const [offer] = await incoming;
      return [out, await offer.accept()];
    },
    async close() {
      await Promise.all(managers.map((manager) => manager.destroy()));
      network.close();
    },
  };
}

type Player = Parameters<Call['subscribe']>[0];
type Sink = { ready(): boolean; writeFrame(frame: Int16Array): void };

/** Speaks a tone into a call, one frame at a time, until it is told to stop. */
export function speak(call: Call, hertz: number): () => void {
  let sample = 0;
  let timer: NodeJS.Timeout | undefined;
  const player = {
    subscribe(sink: Sink) {
      timer = setInterval(() => {
        if (!sink.ready()) return;
        sink.writeFrame(
          Int16Array.from({ length: SAMPLES }, () =>
            Math.round(
              10_000 * Math.sin((2 * Math.PI * hertz * sample++) / RATE),
            ),
          ),
        );
      }, 60);
    },
    unsubscribe: () => clearInterval(timer),
  };
  call.subscribe(player as unknown as Player);
  return () => clearInterval(timer);
}

/** The loudest frequency of a second of sound that is not silent, in steps of 10 Hz. */
export async function hear(call: Call): Promise<number> {
  const stream: Readable = call.receiver.subscribe();
  const sound: number[] = [];
  const limit = delay(10_000, undefined, { ref: false }).then(() =>
    assert.fail('No second of sound in 10 s'),
  );
  const enough = (async () => {
    for await (const chunk of stream) {
      const bytes = chunk as Buffer;
      const frame = Array.from({ length: bytes.length / 2 }, (_, at) =>
        bytes.readInt16LE(at * 2),
      );
      if (sound.length || Math.max(...frame.map(Math.abs)) > 1000)
        sound.push(...frame);
      if (sound.length >= RATE) return;
    }
  })();
  await Promise.race([enough, limit]);
  return loudest(sound);
}

/** The loudest frequency of a second of sound, in steps of 10 Hz. */
export function loudest(sound: number[]): number {
  const power = (hertz: number) => {
    let [real, imaginary] = [0, 0];
    sound.forEach((value, at) => {
      const angle = (2 * Math.PI * hertz * at) / RATE;
      real += value * Math.cos(angle);
      imaginary += value * Math.sin(angle);
    });
    return Math.hypot(real, imaginary);
  };
  const steps = Array.from({ length: 190 }, (_, at) => 100 + at * 10);
  return steps.reduce((best, hertz) =>
    power(hertz) > power(best) ? hertz : best,
  );
}
