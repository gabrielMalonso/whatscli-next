import type { BinaryNode, CallStanzaDecision, WASocket } from 'baileys';
import type { Call, CallState, IncomingCall } from 'baileys-voip';
import type { CallEngine, createCallEngine } from './call-engine.js';
import type { CallCommand } from './call-request.js';
import { CallAudio, callSounds } from './call-sound.js';
import { refuse } from './errors.js';
import type { RecoveryClock } from './health.js';
import type { Account } from './own-jids.js';
import { NotSentError } from './send-media.js';
import type { Calls, CallView } from './store-calls.js';
import type { Store } from './store.js';

/** A call ends when no client that takes calls was there for this long. */
export const CLIENT_GONE_MS = 15_000;
/** How long the other side rings, as in WhatsApp Web. */
export const RINGS_MS = 90_000;
/** WhatsApp holds its next stanzas, and the SDK its events, until a stanza of a call is confirmed. */
export const STANZA_MS = 5000;
/** From the request to an offer or an answer that left. */
export const SETUP_MS = 20_000;
/** What the end of a call may delay the end of the runtime. */
export const GOODBYE_MS = 1000;

/** One connection. The engine loads with its first call. */
type Line = {
  sock: WASocket;
  engine?: Promise<CallEngine> | undefined;
  /** The calls whose stanzas are for the engine; the SDK alone answers those of any other. */
  taken: Set<string>;
  /** Those that can be answered here. */
  ringing: Map<string, IncomingCall>;
  isOver: boolean;
};

/** The one call that this runtime is in, from before it has an ID. */
type Live = {
  on: Line;
  id?: string;
  /** Commits the ID that the engine chose, before its offer leaves. */
  commit?: (id: string) => void;
  setup: Promise<unknown>;
  call?: Call;
  stopRinging?: () => void;
  isOver: boolean;
};

type Fact = Parameters<Calls['note']>[1];

const bySdk: CallStanzaDecision = { ack: 'baileys' };
const ignore = (): void => {};

/**
 * Makes, answers, declines and ends calls, one at a time, for the clients of the socket. Every step
 * is written down before it leaves. An error here ends a call, and never the connection: nothing of
 * the engine is thrown to the runtime, nor is a text of it told, which can have a number or an
 * address. See docs/internals/calls.md.
 */
export function callControl({
  store,
  clock,
  fatal,
  connected,
  me,
  isAllowed,
  settle,
  createEngine,
}: {
  store: Pick<Store, 'calls' | 'transaction' | 'request' | 'saveRequest'>;
  clock: RecoveryClock;
  fatal: () => never;
  /** The open socket, or a refusal. */
  connected: () => WASocket;
  me: () => Account;
  /** Whether the runtime may do something with this person. */
  isAllowed: (jid: string) => boolean;
  /** Looks again at when a call can no longer be ringing. */
  settle: () => void;
  createEngine: typeof createCallEngine;
}) {
  let line: Line | undefined;
  let live: Live | undefined;
  let waits = 0;
  let cancelLease: (() => void) | undefined;
  let isStopped = false;

  function note(id: string, fact: Fact): void {
    try {
      store.calls.note(id, fact, clock.now());
    } catch {
      fatal();
    }
  }
  const sounds = callSounds({ clock, sign: () => sign() });
  const isDone = ({ state }: CallView) =>
    state === 'ended' || state === 'unknown';
  // However it is over, also by a stanza or because nobody knows.
  store.calls.onChange = (call) => {
    if (isDone(call)) sounds.close(call.id);
  };
  const viewOf = (id: string): CallView => store.calls.view(id)!;
  function within<T>(work: Promise<T>, limit: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const cancel = clock.schedule(
        () => reject(new Error('The engine of calls took too long')),
        limit,
      );
      void work.then(resolve, reject).finally(cancel);
    });
  }

  /** The engine has nothing more to do for it. */
  const forget = (on: Line, id: string) =>
    void on.engine?.then((engine) => engine.forget(id), ignore);

  /** The first end of a call counts, and lets another begin. */
  function end(mine: Live, fact: Fact): void {
    if (mine.isOver) return;
    mine.isOver = true;
    mine.stopRinging?.();
    if (live === mine) live = undefined;
    if (mine.id !== undefined) {
      sounds.close(mine.id);
      // No server holds the goodbye.
      forget(mine.on, mine.id);
      return note(mine.id, fact);
    }
    // The engine may still try to send its offer, which must not pass for that of the next call.
    release(mine.on, fact);
  }
  /** Also of a call that is still being made: then as soon as there is one to end. */
  async function hangUp(mine: Live, limit = STANZA_MS): Promise<void> {
    end(mine, 'hung-up');
    await within(
      mine.call ? mine.call.hangup() : mine.setup.then(() => {}),
      limit,
    ).catch(ignore);
  }
  function heard(mine: Live, { status, endReason }: CallState): void {
    if (mine.isOver || mine.id === undefined) return;
    const { id } = mine;
    switch (`${status}` as const) {
      case 'offering':
      case 'waiting':
        return;
      case 'ringing':
        return note(id, 'ringing');
      case 'connecting':
      case 'active':
        mine.stopRinging?.();
        // For a received call, it was already written down that it was answered here.
        if (mine.commit) note(id, 'answered');
        if (`${status}` === 'active') note(id, 'active');
        return;
      case 'ended':
        switch (endReason?.by) {
          case 'peer':
            return end(
              mine,
              endReason.reason === 'declined' ? 'declined' : 'over',
            );
          case 'connection':
            return end(mine, 'lost');
          default:
            return end(mine, 'failed');
        }
    }
  }
  /** The engine has the call now. Who gave it up meanwhile ends it here. */
  async function attach(mine: Live, call: Call): Promise<void> {
    mine.call = call;
    if (mine.isOver) return call.hangup();
    call.on('stateChange', (_before: CallState, now: CallState) =>
      heard(mine, now),
    );
    sounds.of(mine.id!).attach(call, () => {
      end(mine, 'failed');
      void hangUp(mine);
    });
    if (mine.commit) note(mine.id!, 'left');
    heard(mine, call.state);
  }

  /** Takes the engine out of a connection, with the calls that it has. Nothing else of it leaves. */
  function release(from: Line, fact: Fact): void {
    const { engine } = from;
    from.engine = undefined;
    if (live?.on === from) end(live, fact);
    for (const id of from.ringing.keys())
      try {
        store.calls.giveUp(id, clock.now());
      } catch {
        fatal();
      }
    from.ringing.clear();
    for (const id of from.taken) sounds.close(id);
    from.taken.clear();
    void engine?.then(({ close }) => close(), ignore);
  }
  function engineOf(on: Line): Promise<CallEngine> {
    if (on.engine) return on.engine;
    const isCurrent = () => !on.isOver && on.engine === loading;
    const loading: Promise<CallEngine> = createEngine(on.sock, {
      beforeOffer(id) {
        // What was given up before it left never leaves.
        if (!isCurrent() || !live?.commit || live.id !== undefined)
          throw new Error('Nobody asked for this call');
        live.commit(id);
        live.id = id;
        on.taken.add(id);
      },
    }).then(
      (engine) => {
        engine.manager.on('incoming', (call: IncomingCall) => {
          if (!isCurrent() || call.isGroup || call.isVideo) return;
          // Its offer came again: it was answered already.
          if (live?.id === call.id) return;
          on.ringing.set(call.id, call);
          note(call.id, 'ringing');
          engine.ring(call, !live && isClientHere());
        });
        return engine;
      },
      (error: unknown) => {
        // The next call tries again.
        if (on.engine === loading) on.engine = undefined;
        throw error;
      },
    );
    on.engine = loading;
    return loading;
  }

  const isClientHere = () => waits > 0 || cancelLease !== undefined;
  /** A client that takes calls gave a sign. Without another one in time, the call ends. */
  function sign(): void {
    cancelLease?.();
    cancelLease =
      waits || isStopped
        ? undefined
        : clock.schedule(() => {
            cancelLease = undefined;
            if (live) void hangUp(live);
            void line?.engine?.then(({ rest }) => rest(), ignore);
          }, CLIENT_GONE_MS);
  }
  /** One-to-one, by voice, live, and of somebody with whom the runtime may speak. */
  function canRingHere(id: string, { attrs, content }: BinaryNode): boolean {
    if (!isClientHere() || attrs.offline) return false;
    // Without its offer, the engine cannot have a call.
    if (!Array.isArray(content) || content[0]?.tag !== 'offer') return false;
    const call = store.calls.view(id);
    return (
      call?.state === 'offered' &&
      call.direction === 'incoming' &&
      call.group === false &&
      call.video === false &&
      call.jid !== null &&
      isAllowed(call.jid)
    );
  }
  /** Who confirms a stanza of a call. Always answers, and in time. */
  async function decide(
    on: Line,
    node: BinaryNode,
  ): Promise<CallStanzaDecision> {
    // The SDK asks before the stanza is written down, in the same turn.
    await undefined;
    try {
      const { content } = node;
      const id = Array.isArray(content) && content[0]?.attrs['call-id'];
      if (isStopped || on.isOver || !id) return bySdk;
      if (!on.taken.has(id)) {
        if (!canRingHere(id, node)) return bySdk;
        on.taken.add(id);
      }
      const given = engineOf(on).then(({ receive }) => receive(node));
      const decision = await within(given, STANZA_MS).catch(() => {
        release(on, 'failed');
      });
      // Written down as over, it must not go on, whatever the engine made of the stanza.
      if (store.calls.view(id)?.state === 'ended') {
        if (live?.id === id) void hangUp(live);
        else {
          on.ringing.delete(id);
          forget(on, id);
        }
      }
      return decision ?? bySdk;
    } catch {
      return bySdk;
    }
  }

  /** Refuses a call while there is another one. */
  function checkFree(): void {
    if (live)
      refuse(
        'call-in-progress',
        'This account is in another call; nothing was done',
      );
  }
  function ringingCall(callId: string): IncomingCall {
    const call = line?.ringing.get(callId);
    if (!call || viewOf(callId).state !== 'ringing')
      refuse(
        'call-not-ringing',
        'This call does not ring here: it is over, it began before a client was here, or it was given up; nothing was done',
      );
    return call;
  }
  async function answer(callId: string): Promise<void> {
    const incoming = ringingCall(callId);
    checkFree();
    connected();
    const mine: Live = {
      on: line!,
      id: callId,
      setup: Promise.resolve(),
      isOver: false,
    };
    live = mine;
    line!.ringing.delete(callId);
    note(callId, 'answered-here');
    mine.setup = engineOf(mine.on)
      .then((engine) => engine.answer(incoming))
      .then((call) => attach(mine, call));
    try {
      await within(mine.setup, SETUP_MS);
    } catch {
      end(mine, 'failed');
      refuse('call-failed', 'The call could not be answered, and ended here');
    }
  }
  async function decline(callId: string): Promise<void> {
    const incoming = ringingCall(callId);
    connected();
    line!.ringing.delete(callId);
    note(callId, 'declined-here');
    forget(line!, callId);
    await within(incoming.reject(), STANZA_MS).catch(() =>
      refuse(
        'call-failed',
        'The call was declined here, but WhatsApp may not know it',
      ),
    );
  }

  return {
    /** Handles the stanzas of a connection, until it closes. */
    join(sock: WASocket): void {
      const on: Line = {
        sock,
        taken: new Set(),
        ringing: new Map(),
        isOver: false,
      };
      line = on;
      // The sockets of most tests have no calls.
      if (typeof sock.setCallStanzaHandler === 'function')
        sock.setCallStanzaHandler((node) => decide(on, node));
      sock.ev.on('connection.update', ({ connection }) => {
        if (connection !== 'close' || on.isOver) return;
        on.isOver = true;
        release(on, 'lost');
      });
    },
    /** Answers a wait for events, whose client takes calls while it waits. */
    async attend<T>(takesCalls: true | undefined, wait: () => T | Promise<T>) {
      if (!takesCalls) return wait();
      waits++;
      sign();
      try {
        return await wait();
      } finally {
        waits--;
        sign();
      }
    },
    sign,
    checkFree,
    /** Loads the engine, or refuses. */
    async ready(): Promise<void> {
      connected();
      if (line) await engineOf(line);
    },
    /** Calls, for an intent already stored under this key. Nothing waits between the two. */
    async place(key: string, peer: string): Promise<void> {
      const on = line;
      if (!on || on.isOver || isStopped)
        throw new NotSentError('connection-lost', undefined);
      const mine: Live = {
        on,
        setup: Promise.resolve(),
        isOver: false,
        commit(id) {
          store.transaction(() => {
            store.calls.place(id, peer, me(), clock.now());
            store.saveRequest({ ...store.request(key)!, callId: id });
          });
          settle();
          mine.stopRinging = clock.schedule(() => void hangUp(mine), RINGS_MS);
        },
      };
      live = mine;
      mine.setup = engineOf(on)
        .then(({ manager }) => manager.place(peer))
        .then((call) => attach(mine, call));
      try {
        await within(mine.setup, SETUP_MS);
      } catch (cause) {
        end(mine, 'failed');
        throw mine.id === undefined
          ? new NotSentError('call-failed', cause)
          : cause;
      }
    },
    async run(request: Exclude<CallCommand, { command: 'call-start' }>) {
      const { command, callId } = request;
      sign();
      const call = store.calls.view(callId);
      if (!call)
        refuse(
          'call-not-found',
          'No call is known by this ID; nothing was done',
        );
      if (command === 'call-mute' || command === 'call-audio') {
        // From the offer on, so that who answers has the sound ready.
        if (isDone(call) || !line?.taken.has(callId))
          refuse(
            'call-not-in-progress',
            'This runtime is not in this call, and it does not ring here; nothing was done',
          );
        const sound = sounds.of(callId);
        const answer = () => ({ call: viewOf(callId), muted: sound.isMuted });
        if (command === 'call-audio')
          return new CallAudio(answer(), (...client) => sound.join(...client));
        await within(sound.mute(request.value), STANZA_MS).catch(() =>
          refuse(
            'mute-failed',
            'The change was made here, but WhatsApp may not know it; ask again',
          ),
        );
        return answer();
      }
      // The other side can offer it again as one of these, and it must still end.
      if (command !== 'call-hangup' && (call.group || call.video))
        refuse(
          'call-not-supported',
          'Only voice calls between two people can be used here; nothing was done',
        );
      const isMine = live?.id === callId;
      switch (command) {
        case 'call-answer':
          // Asked for again, it is the same call.
          if (!isMine || call.direction !== 'incoming') await answer(callId);
          break;
        case 'call-reject':
          if (call.outcome !== 'declined') await decline(callId);
          break;
        case 'call-hangup':
          if (isMine) await hangUp(live!);
          else if (!isDone(call))
            refuse(
              'call-not-in-progress',
              'This runtime is not in this call; nothing was done',
            );
      }
      return { call: viewOf(callId) };
    },
    /** Ends the call, if there is one, and only then is there something to wait for. */
    stop(): Promise<void> | undefined {
      isStopped = true;
      sign();
      const on = line;
      const close = () => {
        if (!on) return;
        on.isOver = true;
        release(on, 'hung-up');
      };
      if (live) return hangUp(live, GOODBYE_MS).then(close);
      close();
      return undefined;
    },
  };
}
