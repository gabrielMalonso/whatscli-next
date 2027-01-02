import type { WASocket } from 'baileys';
import type { Call, IncomingCall } from 'baileys-voip';
import { createCallEngine } from '../../src/call-engine.js';
import { createRuntime as actualRuntime } from '../../src/runtime.js';
import type { RuntimeOptions } from '../../src/runtime.js';
import {
  callNetwork,
  engineOn,
  hear,
  plainDialer,
  speak,
} from '../call-loopback.js';

/** What the phone of the other person does, and what it then tells. */
export type PhoneOrder = 'place' | 'hear' | 'hangup' | 'stanzas' | 'memory';

const network = await callNetwork();
const phone = await engineOn(network.sides.caller);
let call: Call | undefined;
let silence = () => {};
let latest: { at: number; loud: boolean } = { at: 0, loud: false };
phone.on('incoming', (offer: IncomingCall) => {
  void offer.accept().then(take);
});
function take(taken: Call): void {
  call = taken;
  silence = speak(call, 1000);
  call.receiver.subscribe().on('data', (piece: Buffer) => {
    let peak = 0;
    for (let at = 0; at < piece.length; at += 2)
      peak = Math.max(peak, Math.abs(piece.readInt16LE(at)));
    const loud = peak > 1000;
    // The parent has the same clock.
    if (loud !== latest.loud) {
      latest = { at: Date.now(), loud };
      process.send?.({ changed: latest });
    }
  });
}
const orders: Record<PhoneOrder, () => unknown> = {
  place: async () => {
    take(await phone.place(network.sides.answerer.lid.replace(':1@', '@')));
  },
  hear: () => hear(call!),
  hangup: () => call!.hangup(),
  stanzas: () => network.stanzas.map(({ tag }) => tag),
  memory: () => {
    globalThis.gc?.();
    return process.memoryUsage();
  },
};
process.on(
  'message',
  ({ order, what }: { order: number; what: PhoneOrder }) => {
    Promise.resolve(orders[what]()).then(
      (result) => process.send?.({ done: order, result }),
      (error: unknown) => process.send?.({ done: order, error: String(error) }),
    );
  },
);

/** The runtime of who is called, whose WhatsApp is this process. */
export function createRuntime(options: RuntimeOptions) {
  const runtime = actualRuntime(
    { ...options, connect: true },
    () => {
      const { sock } = network.sides.answerer;
      setImmediate(() =>
        sock.ev.emit('connection.update', { connection: 'open' }),
      );
      // What asks whether a silent connection still lives.
      const query = async () => sock.ws.emit('frame');
      return Object.assign(sock, { query }) as WASocket;
    },
    undefined,
    undefined,
    (sock, more) => createCallEngine(sock, { ...more, dialRelay: plainDialer }),
  );
  return {
    ...runtime,
    /** The phone goes too, or its process would not end. */
    async close() {
      await runtime.close();
      silence();
      await phone.destroy();
      network.close();
      process.disconnect?.();
    },
  };
}
