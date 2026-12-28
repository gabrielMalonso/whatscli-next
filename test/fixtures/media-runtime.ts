import { EventEmitter } from 'node:events';
import type { WAMessage, WASocket } from 'baileys';
import { createRuntime as actualRuntime } from '../../src/runtime.js';
import type { RuntimeOptions } from '../../src/runtime.js';
import { encrypted, image } from './media-files.js';

/** 40 MiB, more than any buffer on the way should hold. */
export const bigBytes = 40 * 1024 * 1024;

/** The parent hears what WhatsApp was asked for, and how much of it was taken. */
const tell = (message: Record<string, unknown>) => process.send?.(message);

async function answer(path: string): Promise<Response> {
  tell({ asked: path });
  if (path.startsWith('expired')) return new Response(null, { status: 410 });
  if (path.startsWith('old')) return new Response(null, { status: 403 });
  const body = await encrypted(
    path.startsWith('big')
      ? Buffer.alloc(bigBytes, path)
      : Buffer.from(`Fictional file ${path}`),
  );
  if (path === 'corrupt') body[body.length - 1]! ^= 1;
  let taken = 0;
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          // One that starts and then waits for ever.
          if (path === 'endless' && taken) return new Promise(() => {});
          const chunk = body.subarray(taken, (taken += 65536));
          if (path === 'endless') controller.enqueue(Buffer.alloc(64));
          else if (chunk.length) controller.enqueue(chunk);
          else controller.close();
        },
        cancel: () => void tell({ cancelled: path, taken }),
      },
      { highWaterMark: 0 },
    ),
  );
}

export function createRuntime(options: RuntimeOptions) {
  // The only network of this child: generated files.
  globalThis.fetch = async (input) =>
    answer(
      new URL(input instanceof Request ? input.url : input).pathname.slice(1),
    );
  const events = new EventEmitter();
  const runtime = actualRuntime(
    { ...options, connect: true },
    () =>
      ({
        ev: events,
        ws: { isClosed: true },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
        updateMediaMessage: async (message: WAMessage) => {
          tell({ reupload: message.key.id });
          if (message.key.id === 'expired-lost')
            throw Object.assign(new Error('Fictional answer of the phone'), {
              output: { statusCode: 404 },
            });
          return {
            ...message,
            message: image(
              message.key.id === 'old-lost' ? 'old-still' : 'sent-again',
            ),
          };
        },
      }) as unknown as WASocket, // Deliberately partial SDK boundary.
  );
  return {
    ...runtime,
    start() {
      runtime.start();
      events.emit('connection.update', { connection: 'open' });
      tell({ ready: true });
    },
  };
}
