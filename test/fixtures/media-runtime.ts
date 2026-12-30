import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { generateWAMessage } from 'baileys';
import type { AnyMessageContent, WAMessage, WASocket } from 'baileys';
import { createRuntime as actualRuntime } from '../../src/runtime.js';
import type { RuntimeOptions } from '../../src/runtime.js';
import { encrypted, image } from './media-files.js';

/** 40 MiB, more than any buffer on the way should hold. */
export const bigBytes = 40 * 1024 * 1024;

/** The parent chooses how uploads go; `wait` never ends. */
export type Uploads = 'work' | 'fail' | 'wait';
let uploads: Uploads = 'work';
export type Orders = {
  order?: number;
  uploads?: Uploads;
  holdRoute?: true;
  emit?: [string, unknown];
  release?: true;
};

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
    path.startsWith('voice')
      ? 'audio'
      : path === 'gif'
        ? 'video'
        : path === 'document'
          ? 'document'
          : 'image',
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
  globalThis.fetch = async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const path = pathname.slice(1);
    if (path.startsWith('held')) await held('asked', path);
    return answer(path);
  };
  /** Tells the parent that this waits, until the parent lets it go on. */
  const held = async (name: string, value: string) => {
    tell({ [name]: value });
    await new Promise<void>((resolve) => (release = resolve));
  };
  let release = () => {};
  let holdRoute = false;
  process.on('message', (message: Orders) => {
    if (message.uploads) uploads = message.uploads;
    if (message.holdRoute) holdRoute = true;
    // What WhatsApp says, as the SDK announces it.
    if (message.emit) events.emit(...message.emit);
    if (message.release) release();
    tell({ done: message.order });
  });
  // Listening must not hold the exit.
  process.channel?.unref();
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
        waUploadToServer: async () => {
          tell({ uploading: true });
          if (uploads === 'wait') return new Promise(() => {});
          if (uploads === 'fail') throw new Error('Fictional upload failure');
          return { mediaUrl: 'https://mmg.whatsapp.net/up', directPath: '/up' };
        },
        executeUSyncQuery: async () => {
          if (holdRoute) await held('routing', 'held');
          return { list: [], sideList: [] };
        },
        // As the SDK does: the message exists only after its upload.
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
          tell({ sent: options.messageId, to, content: message.message });
          return message;
        },
        groupMetadata: async (id: string) => ({
          id,
          addressingMode: 'lid',
          participants: [{ id: '123450002@lid', admin: null }],
        }),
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
