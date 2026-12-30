import { EventEmitter } from 'node:events';
import type { WASocket } from 'baileys';
import { createRuntime as actualRuntime } from '../../src/runtime.js';
import type { RuntimeOptions } from '../../src/runtime.js';

/** What WhatsApp's side says next, and when all of it was committed, for any process here. */
export type Said = { event: string; value: unknown }[];
export type Committed = { committed: number };

/** The runtime over an in-memory socket that says what the test tells it to. */
export function createRuntime(options: RuntimeOptions) {
  const events = new EventEmitter();
  process.on('message', (said: Said) => {
    for (const { event, value } of said) events.emit(event, value);
    const committed = performance.timeOrigin + performance.now();
    process.send?.({ committed } satisfies Committed);
  });
  const runtime = actualRuntime(
    { ...options, connect: true },
    () =>
      ({
        ev: events,
        ws: { isClosed: true },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
      }) as unknown as WASocket,
  );
  return {
    ...runtime,
    start() {
      runtime.start();
      events.emit('connection.update', { connection: 'open' });
      process.send?.('ready');
    },
    async close() {
      await runtime.close();
      process.disconnect?.();
    },
  };
}
