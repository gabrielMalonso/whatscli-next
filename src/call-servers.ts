import type { BinaryNode } from 'baileys';
import type {
  RelayChannel,
  RelayDialer,
  RelayEndpoint,
  RelayEvents,
} from 'baileys-voip';
import { BlockList, isIPv4 } from 'node:net';

/** WhatsApp offers three. */
const MOST_SERVERS = 3;
/** How much longer an earlier server may take than the first one that opened. */
const PREFER_MS = 250;
/** How long a call waits for a server to open before it goes on without one. */
const CHOOSE_MS = 3000;
/** One that falls, or does not open, is tried again, as WhatsApp Web does. */
const AGAIN_MS = 1000;
const MOST_DIALS = 3;
/** No call rings for longer. */
const LIFE_MS = 120_000;
/** An open server that says nothing for this long after the first packet is dialed again. */
export const MUTE_MS = 700;
/** The port of WhatsApp Web, which the engine also prefers. */
const WEB_PORT = 3480;

type Timer = ReturnType<typeof setTimeout>;
const after = (ms: number, run: () => void): Timer =>
  setTimeout(run, ms).unref();

const notPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  notPublic.addSubnet(network, prefix);

/** Dials only what can be a server of WhatsApp: a stanza must not reach into the local network. */
export function publicOnly(dial: RelayDialer): RelayDialer {
  return async (endpoint, events) => {
    const { ip, port } = endpoint;
    if (!isIPv4(ip) || notPublic.check(ip) || !(port > 0 && port < 65_536))
      throw new Error('This is no address of a media server');
    return dial(endpoint, events);
  };
}

const childrenOf = ({ content }: BinaryNode): BinaryNode[] =>
  Array.isArray(content) ? content : [];
const bytesOf = ({ content }: BinaryNode): Buffer =>
  typeof content === 'string' || content instanceof Uint8Array
    ? Buffer.from(content as Uint8Array)
    : Buffer.alloc(0);

/** The servers that came with a call, which can be beside its offer or inside it. */
export function relayIn(node: BinaryNode): BinaryNode | undefined {
  if (node.tag === 'relay') return node;
  for (const child of childrenOf(node)) {
    const found = relayIn(child);
    if (found) return found;
  }
  return undefined;
}
/** The same stanza, in which WhatsApp offered this server alone. */
export function withOnly(node: BinaryNode, server: BinaryNode): BinaryNode {
  if (!Array.isArray(node.content)) return node;
  const content =
    node.tag === 'relay'
      ? node.content.filter((child) => child.tag !== 'te2' || child === server)
      : node.content.map((child) => withOnly(child, server));
  return { ...node, content };
}

type Offered = { node: BinaryNode; endpoint: RelayEndpoint };
/** What can be dialed of it, with the port that the engine prefers first. */
function serversIn(relay: BinaryNode): Offered[] {
  const children = childrenOf(relay);
  const key = children.find(({ tag }) => tag === 'key');
  if (!key) return [];
  const tokens = (wanted: string) =>
    new Map(
      children
        .filter(({ tag }) => tag === wanted)
        .map((node, at) => [node.attrs.id ?? String(at), bytesOf(node)]),
    );
  const [relayTokens, authTokens] = [tokens('token'), tokens('auth_token')];
  const servers = new Map<string, Offered>();
  for (const node of children) {
    const address = bytesOf(node);
    const { attrs } = node;
    if (node.tag !== 'te2' || address.length !== 6) continue;
    if ((attrs.protocol ?? '0') !== '0') continue;
    const token = relayTokens.get(attrs.token_id ?? '0');
    if (!token?.length) continue;
    const auth = authTokens.get(attrs.auth_token_id ?? '0');
    const ip = address.subarray(0, 4).join('.');
    const port = address.readUInt16BE(4);
    servers.set(`${ip}:${port}`, {
      node,
      endpoint: {
        ip,
        port,
        iceUfrag: (auth?.length ? auth : token).toString('base64'),
        icePwd: bytesOf(key).toString(),
      },
    });
  }
  const rank = ({ node, endpoint }: Offered) =>
    endpoint.port === WEB_PORT ? 0 : node.attrs.is_fna === '1' ? 2 : 1;
  return [...servers.values()]
    .sort((one, other) => rank(one) - rank(other))
    .slice(0, MOST_SERVERS);
}

/** One connection to one server, which can be closed before it opens. */
type Link = {
  opened: Promise<void>;
  isOpen: () => boolean;
  isClosed: () => boolean;
  send: (packet: Uint8Array) => void;
  buffered: () => number;
  /** From here on, what comes goes to `events`. Until then it is dropped. */
  hand: (events: RelayEvents) => void;
  close: () => void;
};
function link(
  dial: RelayDialer,
  endpoint: RelayEndpoint,
  onFall: () => void,
): Link {
  let channel: RelayChannel | undefined;
  let isClosed = false;
  let events: RelayEvents | undefined;
  const opened = dial(endpoint, {
    onPacket: (packet) => {
      if (!isClosed) events?.onPacket(packet);
    },
    onClose: () => {
      const wasOpen = channel !== undefined && !isClosed;
      isClosed = true;
      if (!wasOpen) return;
      if (events) events.onClose();
      else onFall();
    },
  }).then(
    (made) => {
      if (isClosed) {
        made.close();
        throw new Error('This server is no longer needed');
      }
      channel = made;
    },
    () => {
      isClosed = true;
      // The reason can have an address.
      throw new Error('This server did not open');
    },
  );
  opened.catch(() => {});
  return {
    opened,
    isOpen: () => channel !== undefined && !isClosed,
    isClosed: () => isClosed,
    send: (packet) => {
      if (!isClosed) channel?.send(packet);
    },
    buffered: () => channel?.bufferedAmount?.() ?? 0,
    hand: (next) => void (events = next),
    close: () => {
      isClosed = true;
      channel?.close();
    },
  };
}

/**
 * Gives an open connection to the engine. While it rang nothing went through it, so the server may
 * have forgotten it, or it may fall: until the server says something, it is dialed once more, and
 * the one that speaks first stays. It is the same server, so the packets of the engine serve both.
 */
function handOver(
  first: Link,
  dialAgain: () => Link,
  events: RelayEvents,
): RelayChannel {
  let links = [first];
  let hello: Uint8Array | undefined;
  let isHeard = false;
  let isRepeated = false;
  let isClosed = false;
  let mute: Timer | undefined;
  const drop = (gone: Link) => {
    links = links.filter((one) => one !== gone);
    if (!isHeard) repeat();
    if (links.length || isClosed) return;
    isClosed = true;
    clearTimeout(mute);
    events.onClose();
  };
  const listen = (one: Link) =>
    one.hand({
      onPacket: (packet) => {
        if (!isHeard) {
          isHeard = true;
          clearTimeout(mute);
          for (const other of links) if (other !== one) other.close();
          links = [one];
        }
        events.onPacket(packet);
      },
      onClose: () => drop(one),
    });
  function repeat() {
    if (isRepeated || isClosed) return;
    isRepeated = true;
    const other = dialAgain();
    links.push(other);
    listen(other);
    other.opened.then(
      () => {
        if (hello) other.send(hello);
      },
      () => {
        if (links.includes(other)) drop(other);
      },
    );
  }
  listen(first);
  return {
    send: (packet) => {
      if (isClosed) return;
      if (!hello) {
        hello = Uint8Array.from(packet);
        mute = after(MUTE_MS, () => {
          if (!isHeard) repeat();
        });
      }
      for (const one of links) one.send(packet);
    },
    bufferedAmount: () => Math.max(0, ...links.map((one) => one.buffered())),
    close: () => {
      isClosed = true;
      clearTimeout(mute);
      for (const one of links) one.close();
    },
  };
}

export type CallServers = {
  /** The server of this call, once one is open. Nothing, if none opens in time. */
  choose: () => Promise<BinaryNode | undefined>;
  /** The connection that the engine asks for, if it is to one of these servers. */
  take: (
    endpoint: RelayEndpoint,
    events: RelayEvents,
  ) => Promise<RelayChannel> | undefined;
  /** Gives up all that the engine does not have yet. */
  close: () => void;
};

/**
 * Connects to the servers of a call at once, and chooses one: the first in their order, unless
 * another opened well before it. Nothing is sent to any of them. Each choice is told to `onChoice`;
 * there is another one if the server falls before the engine takes it. When the call rang for
 * longer than any can, all closes, and `onEnd` tells it.
 */
export function openServers(
  relay: BinaryNode,
  dial: RelayDialer,
  onChoice: (server: BinaryNode) => void = () => {},
  onEnd: () => void = () => {},
): CallServers {
  const servers = serversIn(relay).map((offered) => ({
    ...offered,
    link: undefined as Link | undefined,
    dials: 0,
  }));
  type Server = (typeof servers)[number];
  const timers = new Set<Timer>();
  const waiting = new Set<(server?: BinaryNode) => void>();
  let chosen: Server | undefined;
  let isPatient = true;
  let isTaken = false;
  let isClosed = false;
  /** Ends the wait of the engine for a connection that is no longer wanted. */
  let giveUp: ((reason: Error) => void) | undefined;

  const later = (ms: number, run: () => void) => {
    const timer = after(ms, () => {
      timers.delete(timer);
      run();
    });
    timers.add(timer);
  };
  const isOpen = ({ link }: Server) => link?.isOpen() === true;
  function look(): void {
    if (isClosed || isTaken || (chosen && isOpen(chosen))) return;
    const at = servers.findIndex(isOpen);
    chosen = undefined;
    if (at < 0) return;
    const isEarlierNear = servers
      .slice(0, at)
      .some(({ link, dials }) => dials === 1 && link?.isClosed() === false);
    if (isPatient && isEarlierNear)
      return later(PREFER_MS, () => {
        isPatient = false;
        look();
      });
    chosen = servers[at]!;
    for (const wake of waiting) wake(chosen.node);
    onChoice(chosen.node);
  }
  function connect(server: Server): void {
    server.dials++;
    const again = () => {
      if (isClosed || isTaken) return;
      if (server.dials < MOST_DIALS) later(AGAIN_MS, () => reconnect(server));
      look();
    };
    server.link = link(dial, server.endpoint, again);
    server.link.opened.then(look, again);
  }
  const reconnect = (server: Server) => {
    if (server.link?.isClosed()) connect(server);
  };
  const stop = (kept?: Server) => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const server of servers) if (server !== kept) server.link?.close();
  };
  function close(): void {
    if (isClosed) return;
    isClosed = true;
    for (const wake of waiting) wake();
    if (!isTaken) return stop();
    giveUp?.(new Error('This call is over'));
  }
  for (const server of servers) connect(server);
  later(LIFE_MS, () => {
    close();
    onEnd();
  });

  return {
    choose: () =>
      new Promise((resolve) => {
        if (isClosed || !servers.length) return resolve(undefined);
        if (chosen && isOpen(chosen)) return resolve(chosen.node);
        // Now somebody waits: those that were given up are tried again, and at once.
        for (const server of servers)
          if (server.link?.isClosed()) {
            server.dials = 0;
            connect(server);
          }
        const wake = (server?: BinaryNode) => {
          waiting.delete(wake);
          clearTimeout(limit);
          resolve(server);
        };
        const limit = after(CHOOSE_MS, () => wake());
        waiting.add(wake);
      }),
    take(endpoint, events) {
      if (isClosed || isTaken) return undefined;
      const server = servers.find(
        ({ endpoint: { ip, port, icePwd } }) =>
          ip === endpoint.ip &&
          port === endpoint.port &&
          icePwd === endpoint.icePwd,
      );
      if (!server) return undefined;
      isTaken = true;
      stop(server);
      const dialAgain = () => link(dial, endpoint, () => {});
      const first =
        server.link?.isClosed() === false ? server.link : dialAgain();
      return new Promise((resolve, reject) => {
        giveUp = (reason) => {
          first.close();
          reject(reason);
        };
        first.opened.then(() => {
          giveUp = undefined;
          resolve(handOver(first, dialAgain, events));
        }, reject);
      });
    },
    close,
  };
}
