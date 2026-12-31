import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionCommand, FileRequest, SendProgress } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { mediaOf, nameOf } from './attached.ts';
import { filesOf, pastedFiles } from './given.ts';
import { bare } from './jpeg.ts';
import { fit } from './picture.ts';
import { Shipping, Shippings } from './shipping.ts';

const chat = '12025550101@s.whatsapp.net';
const other = '12025550102@s.whatsapp.net';

type Asked = {
  request: FileRequest;
  blob: Blob;
  progress: (now: SendProgress) => void;
  answer: (value: unknown) => void;
  fail: (error: unknown) => void;
};

const settled = () => new Promise((resolve) => setImmediate(resolve));

function start() {
  const givenBack: string[] = [];
  const asked: Asked[] = [];
  const stopped: string[] = [];
  const consulted: string[] = [];
  const urls = new Set<string>();
  const acted: {
    command: ActionCommand;
    answer: (value: unknown) => void;
    fail: (error: unknown) => void;
  }[] = [];
  const kept: [string, Blob][] = [];
  const records = new Map<string, unknown>();
  const shipping = new Shipping(
    {
      ship: (_account, _ticket, request, blob, progress) =>
        new Promise((answer, fail) =>
          asked.push({ request, blob, progress, answer, fail }),
        ),
      act: (_account, command) =>
        new Promise((answer, fail) => acted.push({ command, answer, fail })),
      stuck: { keep: (id, blob) => kept.push([id, blob]) },
      stop: (ticket) => stopped.push(ticket),
      giveBack: (_account, { text }) => givenBack.push(text),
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
        film: (file) =>
          file.size === 3
            ? Promise.reject(new Error('not a video'))
            : Promise.resolve({
                blob: new Blob(['still'], { type: 'image/jpeg' }),
                width: 1920,
                height: 1080,
                seconds: 12,
                thumbnail: '/9j/',
              }),
        listen: (file) =>
          file.size === 3
            ? Promise.reject(new Error('not an audio'))
            : Promise.resolve(68),
        toUrl: () => {
          const url = `blob:${urls.size}-${Math.random()}`;
          urls.add(url);
          return url;
        },
        dropUrl: (url) => assert.ok(urls.delete(url)),
      },
    },
    '12025550100',
    () => 1_000_000,
  );
  return {
    shipping,
    asked,
    acted,
    kept,
    givenBack,
    stopped,
    consulted,
    urls,
    records,
  };
}

const said = (text: string) => ({ text, mentions: [] });
const photo = (name = 'praia.jpg') =>
  new File(['original'], name, { type: 'image/jpeg' });
const pdf = (name = 'exame.pdf') =>
  new File(['%PDF'], name, { type: 'application/pdf' });
const names = (shipping: Shipping, jid = chat) =>
  shipping.tray(jid)?.items.map(({ name }) => name);

test('choosing files sends nothing, and they stay in their own chat', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [photo()], 'media');
  await shipping.add(chat, false, [pdf()], 'document');
  assert.deepEqual(names(shipping), ['praia.jpg', 'exame.pdf']);
  assert.equal(shipping.tray(other), null);
  assert.equal(asked.length, 0);
});

test('a photo goes remade, and as a document it goes as it is, with a warning', async () => {
  const { shipping, asked } = start();
  const file = photo();
  await shipping.add(chat, false, [file], 'media');
  await shipping.add(chat, false, [file], 'document');
  const [remade, whole] = shipping.tray(chat)!.items;
  assert.deepEqual([remade!.note, remade!.place], [null, false]);
  assert.match(whole!.note!, /lugar/);
  assert.ok(whole!.place);
  assert.ok(shipping.send(chat, false, true, null, said(' Olha ')));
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
    new File(['bad'], 'b.heic', { type: 'image/heic' }),
    new File(['bad'], 'c.jpg', { type: 'image/jpeg' }),
    new File(['tiff'], 'd.tiff', { type: 'image/tiff' }),
  ];
  await shipping.add(chat, false, files, 'media');
  for (const file of shipping.tray(chat)!.items) {
    assert.equal(file.kind, 'document');
    assert.match(file.note!, /pode levar o lugar/);
  }
  assert.equal(shipping.tray(chat)!.items.length, 4);
  // Where the system opens it, it goes as a photo.
  const heic = new File(['iPhone'], 'e.HEIC');
  await shipping.add(other, false, [heic], 'media');
  assert.equal(shipping.tray(other)!.items[0]!.kind, 'image');
});

test('a video goes as it is with its beginning, and an audio without a caption', async () => {
  const { shipping, asked, urls } = start();
  const video = new File(['film'], 'a.mp4', { type: 'video/mp4' });
  const audio = new File(['song'], 'b.mp3', { type: 'audio/mpeg' });
  await shipping.add(chat, false, [video, audio], 'media');
  const [film, song] = shipping.tray(chat)!.items;
  assert.match(film!.note!, /pode levar o lugar/);
  assert.equal(song!.note, null);
  shipping.send(chat, false, true, null, said('A festa'));
  asked[0]!.answer({ acceptance: 'server-ack' });
  await settled();
  const requests = asked.map(({ request: { key: _key, ...rest } }) => rest);
  assert.deepEqual(requests, [
    {
      jid: chat,
      kind: 'video',
      caption: 'A festa',
      seconds: 12,
      width: 1920,
      height: 1080,
      thumbnail: '/9j/',
    },
    { jid: chat, kind: 'audio', seconds: 68 },
  ]);
  assert.deepEqual(
    asked.map(({ blob }) => blob),
    [video, audio],
  );
  assert.equal(urls.size, 1);
});

test('what this system or WhatsApp does not play goes as a document', async () => {
  const { shipping } = start();
  const files = [
    new File(['bad'], 'a.mp4', { type: 'video/mp4' }),
    new File(['phone'], 'b.mov', { type: 'video/quicktime' }),
    new File(['bad'], 'c.mp3', { type: 'audio/mpeg' }),
    new File(['wave'], 'd.wav', { type: 'audio/wav' }),
    pdf(),
  ];
  await shipping.add(chat, false, files, 'media');
  const { items } = shipping.tray(chat)!;
  assert.deepEqual(
    items.map(({ kind }) => kind),
    files.map(() => 'document'),
  );
  for (const file of items.slice(0, 2))
    assert.match(file.note!, /pode levar o lugar/);
  assert.equal(items.at(-1)!.note, null);
});

const entry = (isDirectory: boolean) => ({
  webkitGetAsEntry: () => ({ isDirectory }) as FileSystemEntry,
});

test('a folder that is dropped stays out, and the files beside it come', async () => {
  const { shipping } = start();
  const dropped = [pdf('1.pdf'), new File([], 'pasta'), pdf('2.pdf')];
  const { files, folders } = filesOf({
    types: ['Files'],
    files: dropped as unknown as FileList,
    items: [entry(false), entry(true), entry(false)],
  });
  await shipping.add(chat, false, files, 'media', folders);
  assert.deepEqual(names(shipping), ['1.pdf', '2.pdf']);
  assert.match(shipping.tray(chat)!.problem!, /pasta/);
  // Alone, it only says so.
  await shipping.add(other, false, [], 'media', 1);
  assert.deepEqual(names(shipping, other), []);
});

test('files are pasted, and what is also words is left to the text box', () => {
  const files = [photo()] as unknown as FileList;
  const items = [entry(false)];
  const paste = (types: string[]) =>
    pastedFiles({ types, files, items }).files.length;
  assert.equal(paste(['Files']), 1);
  assert.equal(paste(['text/html', 'Files']), 1);
  assert.equal(paste(['text/plain', 'Files']), 0);
  assert.equal(paste(['text/plain']), 0);
  assert.equal(pastedFiles(null).files.length, 0);
  const folder = { types: ['Files'], files, items: [entry(true)] };
  assert.deepEqual(pastedFiles(folder), { files: [], folders: 1 });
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

const quoted = {
  message: { jid: chat, text: 'Oi' } as Message,
  selector: { id: 'Q', fromMe: false },
};

test('one text goes once, with the answer or not, in the first file that takes it', async () => {
  const { shipping, asked, givenBack } = start();
  const song = new File(['song'], 'b.mp3', { type: 'audio/mpeg' });
  await shipping.add(chat, false, [song, photo(), pdf()], 'media');
  shipping.send(chat, false, true, quoted, said('Olha'));
  for (const at of [0, 1, 2]) {
    if (at === 1)
      asked[at]!.fail({ code: 'SEND_NOT_UPLOADED', message: 'X', sent: 'no' });
    else asked[at]!.answer({ acceptance: 'server-ack' });
    await settled();
  }
  assert.deepEqual(
    asked.map(({ request }) => [request.caption, !!request.quote]),
    [
      [undefined, true],
      ['Olha', false],
      [undefined, false],
    ],
  );
  // What failed is still there with its text, and only that.
  const failed = shipping.outbox().filter(({ state }) => state === 'refused');
  assert.deepEqual(
    failed.map(({ file, text }) => [file.name, text]),
    [['praia.jpg', 'Olha']],
  );
  // Tried again, it is one more request with it; given up, the text goes back to the box, once.
  shipping.retry(failed[0]!.key);
  assert.equal(asked[3]!.request.caption, 'Olha');
  assert.deepEqual(givenBack, []);
  asked[3]!.fail({ code: 'CANCELLED', sent: 'no' });
  await settled();
  assert.deepEqual(givenBack, ['Olha']);
  assert.equal(asked.length, 4);
});

test('a text too long for one message stays, with the files', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [pdf()], 'document');
  assert.ok(!shipping.send(chat, false, true, null, said('á'.repeat(40_000))));
  assert.match(shipping.tray(chat)!.problem!, /longo demais/);
  shipping.dismiss(chat);
  assert.equal(shipping.tray(chat)!.problem, null);
  assert.deepEqual(names(shipping), ['exame.pdf']);
  assert.equal(asked.length, 0);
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
  records.set(key, { notSent: 'connection-lost' });
  await shipping.check();
  assert.equal(shipping.find(key)!.state, 'refused');
  assert.equal(shipping.find(key)!.refusal, 'a conexão com o WhatsApp caiu.');
});

test('a file that loses its answer while another is asked about is asked about too', async () => {
  const { shipping, asked, records } = start();
  await shipping.add(chat, false, [pdf('a.pdf'), pdf('b.pdf')], 'document');
  shipping.send(chat, false, true, null);
  asked[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await settled();
  let answer = (_record: unknown) => {};
  records.set(
    asked[0]!.request.key,
    new Promise((resolve) => (answer = resolve)),
  );
  const check = shipping.check();
  const { key } = asked[1]!.request;
  records.set(key, { notSent: 'upload-failed' });
  asked[1]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await settled();
  answer(null);
  await check;
  assert.equal(shipping.find(key)!.state, 'refused');
  assert.equal(asked.length, 2);
});

test('what waits or is leaving can be given up, and what is whole cannot', async () => {
  const { shipping, asked, stopped, urls } = start();
  await shipping.add(chat, false, [photo('1.jpg'), photo('2.jpg')], 'media');
  shipping.send(chat, false, true, null);
  const [first, second] = shipping.outbox();
  shipping.cancel(second!.key);
  assert.equal(shipping.find(second!.key), null);
  shipping.cancel(first!.key);
  assert.deepEqual(stopped, [first!.key]);
  asked[0]!.fail({ code: 'CANCELLED', sent: 'no' });
  await settled();
  assert.deepEqual(shipping.outbox(), []);
  assert.equal(urls.size, 0);

  await shipping.add(chat, false, [photo()], 'media');
  shipping.send(chat, false, true, null);
  asked[1]!.progress('whole');
  shipping.cancel(shipping.outbox()[0]!.key);
  assert.equal(stopped.length, 1);
});

test('it goes once the runtime lists it', async () => {
  const { shipping, asked, urls } = start();
  await shipping.add(chat, false, [photo()], 'media');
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

test('files stay in the order they were chosen, also when a photo takes longer', async () => {
  const { shipping } = start();
  const slow = shipping.add(chat, false, [photo('1.jpg')], 'media');
  await Promise.all([
    slow,
    shipping.add(chat, false, [pdf('2.pdf')], 'document'),
  ]);
  assert.deepEqual(names(shipping), ['1.jpg', '2.pdf']);
});

test('what was being prepared never comes back in another choice', async () => {
  const { shipping, urls } = start();
  const old = shipping.add(
    chat,
    false,
    [photo('1.jpg'), photo('2.jpg')],
    'media',
  );
  shipping.empty(chat);
  await Promise.all([
    old,
    shipping.add(chat, false, [photo('3.jpg')], 'media'),
  ]);
  assert.deepEqual(names(shipping), ['3.jpg']);
  assert.equal(shipping.tray(chat)!.preparing, 0);
  assert.equal(urls.size, 1);
});

test('a word that comes after the answer changes nothing', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, false, [pdf()], 'document');
  shipping.send(chat, false, true, null);
  asked[0]!.answer({ acceptance: 'server-ack' });
  await settled();
  asked[0]!.progress('whole');
  assert.equal(shipping.outbox()[0]!.step, 'done');
});

for (const [text, reason] of [
  ['Oi', /não pode ser citada\. “Tentar/],
  [null, /esta conta está com uma versão antiga/],
] as const)
  test(`a refused quote ${text ? 'with' : 'without'} text is left out of the next try`, async () => {
    const { shipping, asked } = start();
    await shipping.add(chat, false, [pdf()], 'document');
    const message = { jid: chat, text } as Message;
    const selector = { id: 'Q', fromMe: false };
    shipping.send(chat, false, true, { message, selector });
    asked[0]!.fail({ code: 'PRECONDITION_FAILED', reason: null, sent: 'no' });
    await settled();
    const [item] = shipping.outbox();
    assert.match(item!.refusal!, reason);
    shipping.retry(item!.key);
    assert.equal(asked[1]!.request.quote, undefined);
  });

test('nothing leaves without a connection, or when the addresses changed', async () => {
  const { shipping, asked } = start();
  await shipping.add(chat, true, [pdf()], 'document');
  assert.ok(!shipping.send(chat, true, false, null));
  assert.match(shipping.tray(chat)!.problem!, /Sem conexão/);
  // Also without a connection: it is said before the click that sends.
  assert.ok(!shipping.send(chat, false, false, null));
  assert.match(shipping.tray(chat)!.problem!, /endereços/);
  assert.equal(asked.length, 0);
  assert.ok(shipping.send(chat, false, true, null), 'the person saw it');
  // The number got a LID, as when the answer comes to a chat started here: it is who it was.
  await shipping.add(chat, false, [pdf()], 'document');
  assert.ok(shipping.send(chat, true, true, null));
});

test('a name keeps its ending and never holds a folder', () => {
  assert.equal(nameOf({ name: '../a\\b.pdf' }), '.._a_b.pdf');
  assert.equal(nameOf({ name: ' ' }), 'documento');
  const long = nameOf({ name: `${'ã'.repeat(300)}.pdf` });
  assert.ok(new TextEncoder().encode(long).length <= 255);
  assert.ok(long.endsWith('.pdf'));
});

test('nothing about a photo stays in it but its colors', () => {
  const part = (kind: number, text: string) => [
    0xff,
    kind,
    0,
    text.length + 2,
    ...new TextEncoder().encode(text),
  ];
  const start = [0xff, 0xd8, ...part(0xe0, 'JFIF')];
  const colors = part(0xe2, 'ICC_PROFILE\0sRGB');
  // The mark of another part, inside the image, is not one.
  const image = [...part(0xda, 'x'), 1, 0xff, 0xe1, 2, 0xff, 0xd9];
  const photo = [
    ...start,
    ...part(0xe1, 'Exif\0\0GPS'),
    ...part(0xe2, 'MPF\0other'),
    ...colors,
    ...part(0xed, 'Photoshop'),
    ...part(0xfe, 'comment'),
    ...image,
  ];
  assert.deepEqual(
    [...Buffer.concat(bare(Uint8Array.from(photo)))],
    [...start, ...colors, ...image],
  );
  for (const broken of [[], start, [1, 2, 3, 4, 5, 6]])
    assert.throws(() => bare(Uint8Array.from(broken)));
});

test('a photo is made smaller, never larger', () => {
  assert.deepEqual(fit(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fit(800, 600, 1600), { width: 800, height: 600 });
  assert.deepEqual(fit(1, 9000, 100), { width: 1, height: 100 });
});

test('a voice message goes as one, answers, and waits for a click when an older runtime refuses', async () => {
  const { shipping, asked } = start();
  const voice = {
    blob: new Blob(['OggS'], { type: 'audio/ogg; codecs=opus' }),
    seconds: 3,
    waveform: 'MjIy',
  };
  shipping.speak(chat, false, voice, null);
  const { key, ...request } = asked[0]!.request;
  assert.deepEqual(request, {
    jid: chat,
    kind: 'audio',
    seconds: 3,
    voice: true,
    waveform: 'MjIy',
  });
  assert.equal(asked[0]!.blob, voice.blob);
  asked[0]!.fail({
    code: 'SEND_VOICE_OUTDATED',
    message: 'Esta conta precisa ser atualizada para enviar mensagens de voz.',
    sent: 'no',
  });
  await settled();
  assert.equal(
    shipping.find(key)!.refusal,
    'esta conta precisa ser atualizada para enviar mensagens de voz.',
  );
  assert.equal(asked.length, 1);
  shipping.retry(shipping.outbox()[0]!.key);
  await settled();
  assert.equal(asked[1]!.blob, voice.blob);
});

test('a voice message holds the closing until it left or was thrown away', async () => {
  let fail: (error: unknown) => void = () => {};
  const held: boolean[] = [];
  const shippings = new Shippings(
    {
      ship: () => new Promise((_, reject) => (fail = reject)),
      act: () => Promise.resolve(null),
      stop: () => {},
      call: () => Promise.resolve(null),
      giveBack: () => {},
      camera: {
        remake: () => Promise.reject(new Error()),
        film: () => Promise.reject(new Error()),
        listen: () => Promise.reject(new Error()),
        toUrl: () => '',
        dropUrl: () => {},
      },
    },
    (waits) => held.push(waits),
  );
  const shipping = shippings.of('+1');
  const blob = new Blob(['OggS'], { type: 'audio/ogg; codecs=opus' });
  shipping.speak(chat, false, { blob, seconds: 3, waveform: 'MjIy' }, null);
  assert.deepEqual(held, [true]);
  fail({ code: 'NOT_RUNNING', sent: 'no' });
  await settled();
  // It is nowhere else, so a refusal does not let it go.
  assert.deepEqual([held, shippings.holds()], [[true], true]);
  assert.ok(shipping.refusedVoice([chat]));
  assert.ok(!shipping.refusedVoice([other]));
  shipping.discard(shipping.outbox()[0]!.key);
  assert.deepEqual([held, shippings.holds()], [[true, false], false]);
});

const sticker = {
  sha256: 'a'.repeat(64),
  blob: new Blob(['RIFF'], { type: 'image/webp' }),
  sound: false,
};

test('a sticker goes by its name alone, once, as an answer, and its message keeps the picture', async () => {
  const { shipping, asked, acted, kept, stopped, urls } = start();
  const quoted = { key: 'q', jid: other } as Message;
  const selector = { id: 'Q', fromMe: false };
  const key = shipping.stick(chat, false, sticker, {
    message: quoted,
    selector,
  });
  const [{ command, answer }] = acted as [(typeof acted)[0]];
  assert.deepEqual(command, {
    command: 'send-sticker',
    key,
    // Where what it answers is stored.
    jid: other,
    sticker: sticker.sha256,
    quote: selector,
  });
  assert.equal(shipping.find(key)!.state, 'sending');
  // It left already: there is nothing to give up.
  shipping.cancel(key);
  assert.deepEqual(stopped, []);
  answer({ messageId: 'M', attempt: 'sdk-returned' });
  await settled();
  assert.equal(shipping.find(key)!.state, 'sent');
  assert.deepEqual(kept, [['M', sticker.blob]]);
  shipping.listed(
    [other],
    [{ id: 'M', fromMe: true, timestamp: 1000 } as Message],
    () => undefined,
  );
  assert.equal(shipping.find(key), null);
  assert.equal(urls.size, 0);
  assert.deepEqual([asked.length, acted.length], [0, 1]);
});

test('a sticker without an answer is never sent again, and a refused one only on a click', async () => {
  const { shipping, acted, consulted } = start();
  const key = shipping.stick(chat, false, sticker, null);
  acted[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await settled();
  assert.equal(shipping.find(key)!.state, 'uncertain');
  shipping.retry(key);
  assert.deepEqual([acted.length, consulted], [1, [key]]);

  const second = shipping.stick(chat, false, sticker, null);
  acted[1]!.fail({ code: 'STICKERS_OUTDATED', sent: 'no' });
  await settled();
  assert.equal(
    shipping.find(second)!.refusal,
    'esta conta precisa ser atualizada para enviar figurinhas.',
  );
  shipping.retry(second);
  await settled();
  const [, , again] = acted;
  assert.equal(again!.command.command, 'send-sticker');
  assert.notEqual(again!.command.key, second);
});

test('a sticker never goes without its sound unless the person says so', async () => {
  const { shipping, acted } = start();
  const refuse = async (reason: string) => {
    const key = shipping.stick(chat, false, { ...sticker, sound: true }, null);
    acted.at(-1)!.fail({ code: 'PRECONDITION_FAILED', reason, sent: 'no' });
    await settled();
    return shipping.find(key)!;
  };
  const without = (at: number) =>
    (acted[at]!.command as { withoutSound?: true }).withoutSound;
  const first = await refuse('sound-not-brought');
  assert.equal(first.refusal, 'o som da figurinha não veio.');
  assert.deepEqual(first.again, ['same', 'without-sound']);
  shipping.retry(first.key);
  await settled();
  assert.deepEqual([without(0), without(1)], [undefined, undefined]);
  acted[1]!.answer({ messageId: 'M', attempt: 'sdk-returned' });
  await settled();

  const second = await refuse('sound-unknown');
  shipping.retry(second.key, 'without-sound');
  await settled();
  assert.equal(without(3), true);
  assert.notEqual(acted[3]!.command.key, second.key);
  // Nor does it look as if it had one, and trying again does not bring the sound back.
  const left = shipping.outbox().at(-1)!;
  assert.equal(mediaOf(left.file).sound, false);
  acted[3]!.fail({ code: 'NOT_CONNECTED', sent: 'no' });
  await settled();
  shipping.retry(left.key);
  await settled();
  assert.equal(without(4), true);
  acted[4]!.answer({ messageId: 'N', attempt: 'sdk-returned' });
  await settled();

  // Asking again for what WhatsApp does not take would change nothing.
  const third = await refuse('unsupported-sound');
  assert.deepEqual(third.again, ['without-sound']);
  shipping.retry(third.key);
  assert.equal(shipping.find(third.key), third);
});

test('a caption keeps who it mentions, also when the file is given up', async () => {
  const jid = '12025550102@s.whatsapp.net';
  const mentions = [{ at: 5, said: '@Ana', jid }];
  const { shipping, asked, givenBack } = start();
  await shipping.add(chat, false, [pdf('a.pdf'), pdf('b.pdf')], 'document');
  const words = { text: ' Oi, @Ana', mentions };
  shipping.send(chat, false, true, null, words);
  assert.deepEqual(asked[0]!.request.caption, {
    text: 'Oi, @12025550102',
    mentions: [jid],
  });
  const [first, second] = shipping.outbox();
  assert.deepEqual(first!.mentions, [{ ...mentions[0]!, at: 4 }]);
  assert.deepEqual(second!.mentions, []);
  asked[0]!.fail({ code: 'CANCELLED', sent: 'no' });
  await settled();
  assert.deepEqual(givenBack, ['Oi, @Ana']);
});
