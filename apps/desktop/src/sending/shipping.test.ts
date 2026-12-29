import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileRequest, SendProgress } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { nameOf } from './attached.ts';
import { fit } from './picture.ts';
import { Shipping } from './shipping.ts';

const chat = '5511900000001@s.whatsapp.net';
const other = '5511900000002@s.whatsapp.net';

type Asked = {
  request: FileRequest;
  blob: Blob;
  progress: (now: SendProgress) => void;
  answer: (value: unknown) => void;
  fail: (error: unknown) => void;
};

const settled = () => new Promise((resolve) => setImmediate(resolve));

function start() {
  const asked: Asked[] = [];
  const stopped: string[] = [];
  const consulted: string[] = [];
  const urls = new Set<string>();
  const records = new Map<string, unknown>();
  const shipping = new Shipping(
    {
      ship: (_account, _ticket, request, blob, progress) =>
        new Promise((answer, fail) =>
          asked.push({ request, blob, progress, answer, fail }),
        ),
      stop: (ticket) => stopped.push(ticket),
      call: (_account, command) => {
        const { key } = command as { key: string };
        consulted.push(key);
        return Promise.resolve(records.get(key) ?? null);
      },
      camera: {
        remake: (file) =>
          file.size === 3
            ? Promise.reject(new Error('not an image'))
            : Promise.resolve({
                blob: new Blob(['smaller'], { type: 'image/jpeg' }),
                width: 1600,
                height: 1200,
                thumbnail: '/9j/',
              }),
        toUrl: () => {
          const url = `blob:${urls.size}-${Math.random()}`;
          urls.add(url);
          return url;
        },
        dropUrl: (url) => assert.ok(urls.delete(url)),
      },
    },
    '5511900000000',
    () => 1_000_000,
  );
  return { shipping, asked, stopped, consulted, urls, records };
}

const photo = (name = 'praia.jpg') =>
  new File(['original'], name, { type: 'image/jpeg' });
const pdf = (name = 'exame.pdf') =>
  new File(['%PDF'], name, { type: 'application/pdf' });
const names = (shipping: Shipping, jid = chat) =>
  shipping.tray(jid)?.items.map(({ file }) => file.name);

test('choosing files sends nothing, and they stay in their own chat', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [photo()], 'photo');
  await shipping.add(chat, false, [pdf()], 'document');
  assert.deepEqual(names(shipping), ['praia.jpg', 'exame.pdf']);
  assert.equal(shipping.tray(other), null);
  assert.equal(asked.length, 0);
});

test('a photo goes remade, and as a document it goes as it is, with a warning', async () => {
  const { shipping, asked } = start();
  const file = photo();
  await shipping.add(chat, false, [file], 'photo');
  await shipping.add(chat, false, [file], 'document');
  const [remade, whole] = shipping.tray(chat)!.items;
  assert.equal(remade!.file.note, null);
  assert.match(whole!.file.note!, /lugar/);
  shipping.caption(chat, remade!.file.id, ' Olha ');
  assert.ok(shipping.send(chat, false, true, null));
  const { key, ...request } = asked[0]!.request;
  assert.ok(key);
  assert.deepEqual(request, {
    jid: chat,
    kind: 'image',
    caption: 'Olha',
    width: 1600,
    height: 1200,
    thumbnail: '/9j/',
  });
  assert.equal(await asked[0]!.blob.text(), 'smaller');
  asked[0]!.answer({ acceptance: 'server-ack', messageId: 'A' });
  await settled();
  assert.equal(asked[1]!.blob, file);
  assert.equal(asked[1]!.request.fileName, 'praia.jpg');
});

test('what cannot be a photo goes as a document, and says so', async () => {
  const { shipping } = start();
  const files = [
    new File(['GIF'], 'a.gif', { type: 'image/gif' }),
    new File(['heic'], 'b.heic', { type: 'image/heic' }),
    new File(['bad'], 'c.jpg', { type: 'image/jpeg' }),
  ];
  await shipping.add(chat, false, files, 'photo');
  for (const { file } of shipping.tray(chat)!.items) {
    assert.equal(file.kind, 'document');
    assert.ok(file.note);
  }
});

test('an empty or too large file stays out, and the others stay', async () => {
  const { shipping } = start();
  const large = pdf('grande.pdf');
  Object.defineProperty(large, 'size', { value: 64 * 1024 * 1024 + 1 });
  await shipping.add(chat, false, [pdf()], 'document');
  await shipping.add(chat, false, [large], 'document');
  assert.match(shipping.tray(chat)!.problem!, /64 MB/);
  await shipping.add(chat, false, [new File([], 'nada.txt')], 'document');
  assert.match(shipping.tray(chat)!.problem!, /vazio/);
  assert.deepEqual(names(shipping), ['exame.pdf']);
});

test('one goes at a time, in order, each once', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [pdf('1.pdf'), pdf('2.pdf')], 'document');
  assert.ok(shipping.send(chat, false, true, null));
  assert.ok(!shipping.send(chat, false, true, null), 'a second press');
  await settled();
  assert.equal(asked.length, 1);
  asked[0]!.progress('whole');
  asked[0]!.answer({ acceptance: 'server-ack', messageId: 'A' });
  await settled();
  assert.deepEqual(
    asked.map(({ request }) => request.fileName),
    ['1.pdf', '2.pdf'],
  );
  assert.notEqual(asked[0]!.request.key, asked[1]!.request.key);
});

test('only the first file answers the message', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [pdf('1.pdf'), pdf('2.pdf')], 'document');
  const message = { jid: chat, text: 'Oi' } as Message;
  const selector = { id: 'Q', fromMe: false };
  assert.ok(!shipping.send(chat, false, true, { message, selector: null }));
  assert.ok(shipping.send(chat, false, true, { message, selector }));
  asked[0]!.answer({ acceptance: 'server-ack' });
  await settled();
  assert.deepEqual(asked[0]!.request.quote, selector);
  assert.equal(asked[1]!.request.quote, undefined);
});

test('a proven failure is sent again only on request, as a new one', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [pdf()], 'document');
  shipping.send(chat, false, true, null);
  asked[0]!.fail({
    code: 'SEND_NOT_UPLOADED',
    message: 'Não subiu.',
    sent: 'no',
  });
  await settled();
  const [item] = shipping.outbox();
  assert.equal(item!.state, 'refused');
  assert.equal(item!.refusal, 'não subiu.');
  assert.equal(asked.length, 1);
  shipping.retry(item!.key);
  await settled();
  assert.equal(asked.length, 2);
  assert.notEqual(asked[1]!.request.key, item!.key);
});

test('without proof it is asked about under its key, and never sent again', async () => {
  const { shipping, asked, consulted, records } = start();
  await shipping.add(chat, false, [pdf()], 'document');
  shipping.send(chat, false, true, null);
  const { key } = asked[0]!.request;
  asked[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await settled();
  assert.deepEqual(consulted, [key]);
  assert.equal(shipping.find(key)!.state, 'uncertain');
  shipping.retry(key);
  await settled();
  assert.equal(asked.length, 1);
  records.set(key, { notSent: 'upload-failed' });
  await shipping.check();
  assert.equal(shipping.find(key)!.state, 'refused');
});

test('what waits or is leaving can be given up, and what is whole cannot', async () => {
  const { shipping, asked, stopped, urls } = start();
  await shipping.add(chat, false, [photo('1.jpg'), photo('2.jpg')], 'photo');
  shipping.send(chat, false, true, null);
  const [first, second] = shipping.outbox();
  shipping.cancel(second!.key);
  assert.equal(shipping.find(second!.key), null);
  // It was still being read: the first word of the other side stops it.
  shipping.cancel(first!.key);
  asked[0]!.progress(0);
  assert.deepEqual(stopped, [first!.key, first!.key]);
  asked[0]!.fail({ code: 'CANCELLED', sent: 'no' });
  await settled();
  assert.deepEqual(shipping.outbox(), []);
  assert.equal(urls.size, 0);

  await shipping.add(chat, false, [photo()], 'photo');
  shipping.send(chat, false, true, null);
  asked[1]!.progress('whole');
  shipping.cancel(shipping.outbox()[0]!.key);
  assert.equal(stopped.length, 2);
});

test('it goes once the runtime lists it', async () => {
  const { shipping, asked, urls } = start();
  await shipping.add(chat, false, [photo()], 'photo');
  shipping.send(chat, false, true, null);
  const message = { id: 'A', fromMe: true, timestamp: 1000 } as Message;
  asked[0]!.answer({ acceptance: 'server-ack', messageId: 'A' });
  await settled();
  shipping.listed([other], [message], () => undefined);
  assert.equal(shipping.outbox().length, 1);
  shipping.listed([chat], [message], () => undefined);
  assert.equal(shipping.outbox().length, 0);
  assert.equal(urls.size, 0);
});

test('nothing leaves without a connection, or when the addresses changed', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, true, [pdf()], 'document');
  assert.ok(!shipping.send(chat, true, false, null));
  assert.match(shipping.tray(chat)!.problem!, /Sem conexão/);
  assert.ok(!shipping.send(chat, false, true, null));
  assert.match(shipping.tray(chat)!.problem!, /endereços/);
  assert.equal(asked.length, 0);
  assert.ok(shipping.send(chat, false, true, null), 'the person saw it');
});

test('what is given up while it is prepared leaves nothing behind', async () => {
  const { shipping, urls } = start();
  const adding = shipping.add(chat, false, [photo()], 'photo');
  shipping.empty(chat);
  await adding;
  assert.equal(shipping.tray(chat), null);
  assert.equal(urls.size, 0);
});

test('a name keeps its ending and never holds a folder', () => {
  assert.equal(nameOf({ name: '../a\\b.pdf' }), '.._a_b.pdf');
  assert.equal(nameOf({ name: ' ' }), 'documento');
  const long = nameOf({ name: `${'ã'.repeat(300)}.pdf` });
  assert.ok(new TextEncoder().encode(long).length <= 255);
  assert.ok(long.endsWith('.pdf'));
});

test('a photo is made smaller, never larger', () => {
  assert.deepEqual(fit(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fit(800, 600, 1600), { width: 800, height: 600 });
  assert.deepEqual(fit(1, 9000, 100), { width: 1, height: 100 });
});
