import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type {
  BridgeEvent,
  MediaRequest,
  StickerRequest,
  Said,
} from '../bridge.ts';
import { readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Files, OpenFiles } from './files.ts';
import type { Source } from './files.ts';
import {
  boxOf,
  duration,
  fileNameOf,
  inPlace,
  isFilm,
  isPdf,
  plainOf,
  isPicture,
  levelsOf,
  paperOf,
  ratioOf,
  sightOf,
  voiceAfter,
} from './look.ts';
import { Heard } from './heard.ts';
import { Player } from './player.ts';
import type { Sound } from './player.ts';
import { Sights } from './sights.ts';
import { Saves, saveNameOf } from './saves.ts';
import {
  inTurn,
  paragraphsOf,
  pieceAt,
  placesOf,
  sentencesOf,
} from './paragraphs.ts';
import { ribbon, shapeOf } from './shape.ts';
import { Transcripts, told } from './transcripts.ts';

test('a large photo stands exactly over the small one of the same message, cut as it is', () => {
  const large = { left: 100, top: 50, width: 800, height: 400 };
  // As wide for its height, so nothing is cut.
  assert.deepEqual(
    boxOf({ left: 600, top: 300, width: 200, height: 100 }, 10, large),
    {
      transform: 'translate(500px, 250px) scale(0.25)',
      clipPath: 'inset(0px 0px round 40px)',
    },
  );
  // A square of the panel shows only its middle.
  assert.deepEqual(
    boxOf({ left: 600, top: 300, width: 100, height: 100 }, 10, large),
    {
      transform: 'translate(450px, 250px) scale(0.25)',
      clipPath: 'inset(0px 200px round 40px)',
    },
  );
});

const chat = '12025550101@s.whatsapp.net';
const message = (id: string, row: object = {}): Message =>
  readMessages(
    [{ id, contentType: 'imageMessage', media: {}, timestamp: 1, ...row }],
    chat,
  )[0]!;
const voice = (id: string) =>
  message(id, { contentType: 'audioMessage', media: { voice: true } });

type Request = MediaRequest | StickerRequest;

/** Files that come when the test says so. */
function pretend() {
  const asked: { id: string; ticket: string; request: Request }[] = [];
  const answers = new Map<string, (answer: Blob | object) => void>();
  const arrive = new Map<string, (bytes: number) => void>();
  const cancelled: string[] = [];
  const alive = new Set<string>();
  let urls = 0;
  const source: Source = {
    bring: (_account, ticket, request, onArrived) => {
      const id = 'sticker' in request ? request.sticker : request.messageId;
      arrive.set(id, onArrived);
      asked.push({ id, ticket, request });
      return new Promise((resolve, reject) =>
        answers.set(id, (answer) =>
          answer instanceof Blob ? resolve(answer) : reject(answer),
        ),
      );
    },
    cancel: (ticket) =>
      cancelled.push(asked.find((one) => one.ticket === ticket)!.id),
    toUrl: () => {
      const url = `blob:${urls++}`;
      alive.add(url);
      return url;
    },
    dropUrl: (url) => alive.delete(url),
  };
  return {
    source,
    asked,
    cancelled,
    alive,
    arrive: (id: string, bytes: number) => arrive.get(id)!(bytes),
    ids: () => asked.map(({ id }) => id),
    answer: async (id: string, answer: Blob | object = new Blob(['x'])) => {
      answers.get(id)!(answer);
      await settle();
    },
  };
}
const state = (files: Files, one: Message) => files.get(one.key)?.state;
function start() {
  const net = pretend();
  const files = new Files(net.source, 'one', true);
  return { net, files };
}

test('two files come at a time, and one that left the screen is not brought', async () => {
  const { net, files } = start();
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => message(id));
  const drops = [a!, b!, c!, d!].map((one) => files.want(one, 'image'));
  assert.deepEqual(net.ids(), ['a', 'b']);
  drops[2]!();
  drops[0]!();
  await settle();
  // `a` was on its way and nobody waits for it; its answer, if any, changes nothing.
  assert.deepEqual(net.cancelled, ['a']);
  assert.deepEqual(net.ids(), ['a', 'b', 'd']);
  await net.answer('a');
  assert.equal(net.alive.size, 0);
  await net.answer('b');
  assert.equal(state(files, b!), 'ready');
  // A redrawn row lets go and wants again at once.
  drops[3]!();
  files.want(d!, 'image');
  await settle();
  assert.deepEqual(net.cancelled, ['a']);
  await net.answer('d');
  assert.equal(state(files, d!), 'ready');
});

test('memory has a ceiling, what is on screen stays, and a chat takes its files along', async () => {
  const net = pretend();
  const open = new OpenFiles(net.source);
  const history = {};
  const connection = (status: 'connected' | 'offline') =>
    open.receive({ type: 'state', account: 'one', status } as BridgeEvent);
  connection('connected');
  const files = open.of('one', history);
  const large = new Blob([new Uint8Array(12 * 1024 * 1024)]);
  const all = ['a', 'b', 'c', 'd'].map((id) => message(id));
  const drops = [];
  for (const one of all) {
    drops.push(files.want(one, 'image'));
    await net.answer(one.id!, large);
  }
  assert.equal(net.alive.size, 4);
  drops[1]!();
  drops[2]!();
  await settle();
  // 48 MB in memory, over the 32 allowed: both that nobody shows have to go.
  assert.deepEqual(
    all.map((one) => state(files, one)),
    ['ready', undefined, undefined, 'ready'],
  );
  assert.equal(open.of('one', history), files);
  open.of('two', {});
  assert.equal(net.alive.size, 2);
  // Not on screen now, and its connection goes.
  drops[0]!();
  await settle();
  connection('offline');
  assert.equal(net.alive.size, 1);
  // Nor does the other one stay once it leaves the screen.
  drops[3]!();
  await settle();
  assert.equal(net.alive.size, 0);
  open.of('one', {});
  assert.equal(net.alive.size, 0);
});

test('only a click tries again, and only the button for it asks the phone', async () => {
  const { net, files } = start();
  const one = message('a');
  const drop = files.want(one, 'image');
  await net.answer('a', { code: 'MEDIA_EXPIRED', message: 'Fictional' });
  assert.equal(state(files, one), 'failed');
  drop();
  await settle();
  files.want(one, 'image');
  assert.equal(net.asked.length, 1);
  files.retry(one.key, true);
  assert.deepEqual(
    net.asked.map(({ request }) => request.reupload),
    [undefined, true],
  );
  await net.answer('a');
  assert.equal(state(files, one), 'ready');
});

test('nothing is asked while the account is down, and it goes on by itself afterwards', async () => {
  const { net, files } = start();
  const [a, b] = [message('a'), message('b')];
  files.want(a, 'image');
  await net.answer('a', { code: 'NOT_RUNNING', message: 'Fictional' });
  files.setConnected(false);
  files.want(b, 'image');
  assert.deepEqual(net.ids(), ['a']);
  files.setConnected(true);
  assert.deepEqual(net.ids(), ['a', 'a', 'b']);
});

test('a large file says how much of it is here, and leaves a place for photos', async () => {
  const { net, files } = start();
  const [a, b] = [message('a'), message('b')];
  const drop = files.want(a, 'video');
  files.want(b, 'pdf');
  files.want(message('c'), 'image');
  assert.deepEqual(net.ids(), ['a', 'c']);
  net.arrive('a', 5);
  assert.deepEqual(files.get(a.key), { state: 'waiting', arrived: 5 });
  // Still the same transfer, and not one more.
  await net.answer('c');
  assert.deepEqual(net.ids(), ['a', 'c']);
  drop();
  await settle();
  assert.deepEqual(net.cancelled, ['a']);
  assert.deepEqual(net.ids(), ['a', 'c', 'b']);
  net.arrive('a', 9);
  assert.equal(files.get(a.key), null);
});

test('a PDF and a text get no address, only their bytes', async () => {
  const { net, files } = start();
  for (const [id, show] of [
    ['a', 'pdf'],
    ['b', 'text'],
  ] as const) {
    files.want(message(id), show);
    await net.answer(id);
    assert.equal(files.get(message(id).key)?.state, 'held');
    assert.ok(!('url' in files.get(message(id).key)!));
  }
});

test('a save goes on by itself, once at a time, until it ends or is cancelled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: {
    ticket: string;
    request: object;
    arrive: (bytes: number | null) => void;
    end: (saved: boolean) => void;
    fail: (error: object) => void;
  }[] = [];
  const stopped: string[] = [];
  const saves = new Saves(
    (_account, ticket, request, _place, arrive) =>
      new Promise((end, fail) =>
        asked.push({ ticket, request, arrive, end, fail }),
      ),
    (ticket) => stopped.push(ticket),
  );
  const one = message('a');
  const save = () => saves.get('one', one)?.state;
  const begin = (how?: { reupload?: boolean; ask?: boolean }) =>
    void saves.start('one', one, 'nota.pdf', how);

  begin();
  begin();
  assert.equal(asked.length, 1);
  assert.equal(save(), 'choosing');
  // The same message in another account is another file.
  assert.equal(saves.get('two', one), null);
  asked[0]!.end(false);
  await settle();
  assert.equal(save(), undefined);

  begin();
  asked[1]!.arrive(7);
  assert.deepEqual(saves.get('one', one), { state: 'saving', arrived: 7 });
  saves.cancel('one', one);
  assert.deepEqual(stopped, [asked[1]!.ticket]);
  begin();
  // What the cancelled one still says is not about this one.
  asked[1]!.arrive(8);
  asked[1]!.fail({ code: 'NOT_RUNNING' });
  await settle();
  assert.equal(save(), 'choosing');
  asked[2]!.fail({ code: 'MEDIA_EXPIRED', message: 'Fictional' });
  await settle();
  assert.equal(save(), 'failed');
  begin({ reupload: true });
  assert.deepEqual(
    asked.map(({ request }) => 'reupload' in request && request.reupload),
    [false, false, false, true],
  );
  // It is being written: a click on what is still drawn must not say that it was cancelled.
  asked[3]!.arrive(null);
  saves.cancel('one', one);
  begin();
  assert.equal(save(), 'writing');
  assert.equal(asked.length, 4);
  asked[3]!.end(true);
  await settle();
  assert.equal(save(), 'saved');
  // The last event can come after the answer.
  asked[3]!.arrive(null);
  assert.equal(save(), 'saved');
  // It says so for a moment, and not over what came after.
  t.mock.timers.tick(1000);
  begin();
  t.mock.timers.tick(5000);
  assert.equal(save(), 'choosing');
  asked[4]!.end(true);
  await settle();
  t.mock.timers.tick(5000);
  assert.equal(save(), undefined);
});

test('a place is asked for when the person wants it, and again when that one fails', async () => {
  const asked: boolean[] = [];
  const saves = new Saves(
    (_account, _ticket, _request, { ask }) => {
      asked.push(ask);
      return Promise.reject(new Error('Fictional'));
    },
    () => {},
  );
  const [one, other] = [message('a'), message('b')];
  await saves.start('one', one, 'nota.pdf', { ask: true });
  await saves.start('one', one, 'nota.pdf');
  await saves.start('one', other, 'nota.pdf');
  await saves.start('one', other, 'nota.pdf');
  assert.deepEqual(asked, [true, true, false, false]);
});

test('what can be seen only once is never saved', async () => {
  const saves = new Saves(
    () => assert.fail('it was asked for'),
    () => {},
  );
  for (const contentType of ['imageMessage', 'videoMessage']) {
    const once = message('a', { contentType, media: { viewOnce: true } });
    await saves.start('one', once, 'Foto.jpg');
    assert.equal(saves.get('one', once), null);
  }
});

test('a photo and a video are saved with when they were sent, and a document with its name', () => {
  // In the time of this computer, whatever that is.
  const timestamp = new Date(2026, 11, 29, 16, 34, 12).getTime() / 1000;
  const name = (contentType: string, media: object, row: object = {}) =>
    saveNameOf(message('a', { contentType, media, timestamp, ...row }));
  assert.equal(
    name('imageMessage', { mimetype: 'image/png' }),
    'Foto 2026-12-29 16.34.12.png',
  );
  assert.equal(name('imageMessage', {}, { timestamp: null }), 'Foto.jpg');
  // What the sender says decides nothing but how one of the known names ends.
  assert.equal(
    name('imageMessage', { mimetype: 'application/x-sh' }),
    'Foto 2026-12-29 16.34.12.jpg',
  );
  assert.equal(
    name('videoMessage', { mimetype: 'Video/WebM; codecs=vp8' }),
    'Vídeo 2026-12-29 16.34.12.webm',
  );
  assert.equal(
    name('audioMessage', { mimetype: 'audio/ogg; codecs=opus', voice: true }),
    'Áudio 2026-12-29 16.34.12.ogg',
  );
  assert.equal(name('documentMessage', { fileName: 'nota.csv' }), 'nota.csv');
  assert.equal(
    name('documentMessage', { mimetype: 'application/pdf' }),
    'documento.pdf',
  );
  assert.equal(name('documentMessage', {}), 'documento');
});

/** An audio element without sound. */
function silence() {
  const heard = new Map<string, () => void>();
  const sound = {
    src: '',
    currentTime: 0,
    duration: Infinity,
    defaultPlaybackRate: 1,
    playbackRate: 1,
    paused: true,
    play() {
      this.paused = false;
      heard.get('play')!();
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
      heard.get('pause')!();
    },
    load() {},
    removeAttribute() {
      this.src = '';
    },
    addEventListener: (event: string, listener: () => void) =>
      heard.set(event, listener),
  };
  return { sound, emit: (event: string) => heard.get(event)!() };
}

test('one audio plays at a time, and the voice messages after it follow', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const player = new Player(sound as unknown as Sound);
  // Newest first, as the runtime gives them.
  const text = message('t', { contentType: 'conversation', media: null });
  const messages = [voice('c'), text, voice('b'), voice('a')];
  const [c, , b, a] = messages as [Message, Message, Message, Message];
  const next = (key: string) => voiceAfter(messages, key);

  player.toggle(files, a, next);
  assert.equal(player.of('one', a.key)?.playing, true);
  await net.answer('a');
  assert.equal(sound.src, 'blob:0');
  player.faster();
  assert.equal(player.of('one', a.key)?.rate, 1.5);
  player.toggle(files, a, next);
  assert.equal(player.of('one', a.key)?.playing, false);
  player.toggle(files, a, next);

  emit('ended');
  assert.equal(player.of('one', a.key), null);
  assert.equal(player.of('one', b.key)?.playing, true);
  await net.answer('b');
  assert.equal(sound.src, 'blob:1');
  // A text comes next, so it ends here.
  emit('ended');
  assert.equal(player.of('one', b.key), null);
  assert.equal(sound.src, '');

  // A file this system cannot play says so instead of looking as if it played.
  player.toggle(files, b, next);
  emit('error');
  assert.equal(player.of('one', b.key), null);
  assert.equal(player.isBroken(b.key), true);

  // The speed is of voice messages: a song has its own, always the same.
  const song = message('s', { contentType: 'audioMessage' });
  player.toggle(files, song, next);
  assert.equal(player.of('one', song.key)?.rate, 1);
  assert.equal(sound.playbackRate, 1);
  player.toggle(files, b, next);
  assert.equal(sound.playbackRate, 1.5);
  player.stop();

  // A video that starts pauses the audio and the video before it, and an audio pauses a video.
  const paused: string[] = [];
  const video = (name: string) => ({ pause: () => paused.push(name) });
  const [first, second] = [video('first'), video('second')];
  player.toggle(files, a, next);
  player.give(first);
  assert.equal(player.of('one', a.key)?.playing, false);
  player.give(second);
  assert.deepEqual(paused, ['first']);
  player.toggle(files, a, next);
  assert.deepEqual(paused, ['first', 'second']);
  player.forget(second);

  // Leaving the chat while a file is on its way plays nothing later.
  player.toggle(files, c, next);
  player.stop();
  await net.answer('c');
  assert.equal(sound.src, '');
});

test('the sound of a sticker waits for its picture, plays once, and never stands still', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const heard: string[] = [];
  const player = new Player(sound as unknown as Sound, (_, { key }) =>
    heard.push(key),
  );
  let drawn = () => {};
  const one = (key: string) => ({
    key,
    files,
    file: `${key} sound`,
    want: () =>
      files.wantAs(`${key} sound`, {
        sticker: key,
        show: 'audio',
        sound: true,
      }),
    picture: `blob:${key}#1`,
    ready: new Promise<void>((over) => (drawn = over)),
  });
  const a = voice('a');
  player.toggle(files, a, () => null);
  await net.answer('a');
  player.faster();

  player.playShort(one('x'));
  assert.equal(player.of('one', a.key), null);
  await net.answer('x');
  assert.equal(sound.src, '');
  drawn();
  await settle();
  assert.equal(sound.src, 'blob:1');
  // The speed is of voice messages.
  assert.equal(sound.playbackRate, 1);
  // Its picture begins only with what is heard.
  assert.equal(player.of('one', 'x')?.begun, false);
  emit('playing');
  assert.equal(player.of('one', 'x')?.begun, true);
  assert.equal(player.of('one', 'x')?.picture, 'blob:x#1');
  assert.deepEqual(heard, []);
  // As with a key of the keyboard: its picture would go on alone.
  sound.pause();
  assert.equal(player.of('one', 'x'), null);
  // The audio before it waits for another click.
  assert.equal(sound.src, 'blob:0');
  assert.equal(player.of('one', a.key)?.playing, false);

  // Stopped before its picture can be drawn, it is never heard.
  player.playShort(one('x'));
  assert.partialDeepStrictEqual(player.audio(), { key: a.key, playing: false });
  player.stop();
  drawn();
  await settle();
  assert.equal(sound.src, 'blob:0');
  player.close();
  assert.equal(player.audio(), null);

  // One that does not come leaves nothing playing.
  player.playShort(one('y'));
  await net.answer('y', { code: 'MEDIA_EXPIRED' });
  assert.equal(player.of('one', 'y'), null);
  assert.equal(files.get('y sound')?.state, 'failed');
});

test('what the sender declared is only a hint', () => {
  const kind = (row: object) => inPlace(message('x', row));
  assert.equal(kind({}), 'photo');
  assert.equal(kind({ media: { viewOnce: true } }), null);
  assert.equal(kind({ media: null }), null);
  assert.equal(kind({ deletion: { source: 'revoke' } }), null);
  assert.equal(kind({ contentType: 'videoMessage' }), 'video');
  assert.equal(
    kind({ contentType: 'videoMessage', media: { viewOnce: true } }),
    null,
  );
  const file = (media: object) =>
    message('x', { contentType: 'documentMessage', media }).media!;
  assert.equal(isPdf(file({ fileName: 'NOTA.PDF' })), true);
  assert.equal(isPdf(file({ fileName: 'nota.pdf.exe' })), false);
  assert.equal(isPicture(file({ fileName: 'PLANTA.JPG' })), true);
  assert.equal(isPicture(file({ mimetype: 'image/png' })), true);
  // No web view of the app draws these, or they are something else.
  for (const fileName of ['foto.heic', 'desenho.svg', 'foto.jpg.exe'])
    assert.equal(isPicture(file({ fileName })), false);
  assert.equal(isFilm(file({ fileName: 'PASSEIO.MP4' })), true);
  assert.equal(isFilm(file({ mimetype: 'video/webm; codecs=vp8' })), true);
  assert.equal(isFilm(file({ fileName: 'IMG_0042.MOV' })), true);
  assert.equal(isFilm(file({ mimetype: 'video/quicktime' })), true);
  for (const fileName of ['passeio.avi', 'passeio.mov.exe', 'passeio.pdf'])
    assert.equal(isFilm(file({ fileName })), false);
  const plain = (media: object) => plainOf(file(media));
  assert.equal(plain({ fileName: 'NOTA.TXT' }), 'text');
  assert.equal(plain({ fileName: 'leia.md', mimetype: 'text/html' }), 'text');
  // Excel says that it is a sheet of its own.
  const excel = 'application/vnd.ms-excel';
  assert.equal(plain({ fileName: 'caixas.csv', mimetype: excel }), 'table');
  assert.equal(plain({ fileName: 'caixas.tsv' }), 'table');
  assert.equal(plain({ mimetype: 'text/plain; charset=utf-8' }), 'text');
  assert.equal(plain({ fileName: 'Ata 12.03', mimetype: 'text/csv' }), 'table');
  assert.equal(plain({ mimetype: 'text/html' }), null);
  // A saved one would open as a page, or as a program.
  for (const end of ['html', 'svg', 'xml', 'txt.exe', 'docx'])
    assert.equal(
      plain({ fileName: `nota.${end}`, mimetype: 'text/plain' }),
      null,
    );
  const sent = (media: object) =>
    sightOf(message('x', { contentType: 'documentMessage', media }));
  assert.equal(sent({ mimetype: 'video/mp4' }), 'video');
  assert.equal(sent({ mimetype: 'image/png' }), 'photo');
  assert.equal(sent({ mimetype: 'text/csv' }), null);
  assert.equal(sent({ mimetype: 'video/mp4', viewOnce: true }), null);
  assert.equal(ratioOf({ width: 900, height: 1200 }), 0.75);
  assert.equal(ratioOf({ width: 1, height: 9000 }), 0.5);
  assert.equal(ratioOf({ width: null, height: 100 }), 1);
  assert.deepEqual(levelsOf(btoa('\0\x32\x64')), [0, 0.5, 1]);
  assert.deepEqual(levelsOf('not base64!'), []);
  assert.deepEqual(levelsOf(null), []);
  assert.equal(duration(68.9), '1:08');
});

test('a name leaves out how it ends only when nothing about the file is lost', () => {
  const paper = (fileName: string | null, mimetype: string | null = null) => {
    const { media } = message('a', { media: { fileName, mimetype } });
    const { kind, label, name } = paperOf(media!);
    return [kind, label, name];
  };
  const pdf = 'application/pdf';
  const office = 'application/vnd.openxmlformats-officedocument';
  assert.deepEqual(paper('Conta de luz.PDF', pdf), [
    'pdf',
    'PDF',
    'Conta de luz',
  ]);
  assert.deepEqual(
    paper('Convite.docx', `${office}.wordprocessingml.document`),
    ['text', 'DOCX', 'Convite'],
  );
  assert.deepEqual(paper('Caixas.xlsx', `${office}.spreadsheetml.sheet`), [
    'sheet',
    'XLSX',
    'Caixas',
  ]);
  assert.deepEqual(paper('Fotos.zip', 'application/octet-stream'), [
    'archive',
    'ZIP',
    'Fotos',
  ]);
  // What it opens as is said, whatever else the sender says.
  assert.deepEqual(paper('conta.pdf.exe', pdf), [
    'other',
    'EXE',
    'conta.pdf.exe',
  ]);
  assert.deepEqual(paper('conta.exe.pdf', pdf), [
    'pdf',
    'PDF',
    'conta.exe.pdf',
  ]);
  assert.deepEqual(paper('conta.docx', pdf), ['text', 'DOCX', 'conta.docx']);
  assert.deepEqual(paper('conta.command'), ['other', 'COMM…', 'conta.command']);
  assert.deepEqual(paper('conta\u202efdp.exe'), [
    'other',
    'EXE',
    'contafdp.exe',
  ]);
  // Hidden characters, and dots at the end, are not in the name of the saved file.
  for (const name of [
    'conta.exe. .',
    'conta.exe\u200d',
    'conta.e\u200dxe',
    'conta.e\nxe',
    'conta.e\u2028xe',
  ])
    assert.deepEqual(paper(name, pdf), ['other', 'EXE', 'conta.exe']);
  assert.deepEqual(paper('Contrato v1.2.pdf', pdf), [
    'pdf',
    'PDF',
    'Contrato v1.2',
  ]);
  // Without an end, the declared type is all there is.
  assert.deepEqual(paper('Ata 12.03', pdf), ['pdf', 'PDF', 'Ata 12.03']);
  assert.deepEqual(paper(null, 'image/png'), ['image', '', 'Documento']);
  assert.deepEqual(paper('.pdf', pdf), ['pdf', 'PDF', '.pdf']);

  const long = message('a', {
    media: { fileName: `${'🎈'.repeat(9000)}.exe` },
  }).media!;
  assert.equal(Array.from(fileNameOf(long)).length, 251);
  assert.ok(fileNameOf(long).endsWith('🎈.exe'));
  assert.equal(paperOf(long).label, 'EXE');
});

test('a voice message is transcribed once, on a click, and a failure can be tried again', async () => {
  const asked: { account: string; request: MediaRequest }[] = [];
  let answer: (() => Said) | undefined;
  const transcripts = new Transcripts(async (account, _ticket, request) => {
    asked.push({ account, request });
    await settle();
    return answer!();
  });
  const fail = (code: string) => () => {
    throw { code, message: 'why' };
  };
  const one = voice('a');
  assert.equal(transcripts.get('one', one), null);

  // Without a key nothing left, and it is as if it was never asked.
  answer = fail('GROQ_KEY_MISSING');
  assert.equal(await transcripts.start('one', one), false);
  assert.equal(transcripts.get('one', one), null);

  answer = fail('GROQ_KEY_REFUSED');
  assert.equal(await transcripts.start('one', one), true);
  assert.deepEqual(transcripts.get('one', one), {
    state: 'failed',
    code: 'GROQ_KEY_REFUSED',
    reason: 'why',
  });

  // It speaks of the last key only.
  transcripts.keyChanged();
  assert.equal(transcripts.get('one', one), null);

  const said = { text: 'Olá', parts: [] };
  answer = () => said;
  const first = transcripts.start('one', one);
  assert.equal(transcripts.get('one', one)?.state, 'waiting');
  // A second click asks nothing, neither now nor once the words are here.
  await transcripts.start('one', one);
  await first;
  await transcripts.start('one', one);
  assert.deepEqual(transcripts.get('one', one), {
    state: 'ready',
    said,
    open: true,
    whole: false,
  });
  // Closed and opened again without asking.
  transcripts.turn('one', one, 'open');
  assert.partialDeepStrictEqual(transcripts.get('one', one), { open: false });
  transcripts.keyChanged();
  await transcripts.start('one', one);
  assert.equal(asked.length, 3);
  // Never the phone, and never another kind of file.
  assert.deepEqual(asked.at(-1), {
    account: 'one',
    request: { jid: chat, messageId: 'a', fromMe: false, show: 'audio' },
  });
  // The other account of the same group has its own.
  assert.equal(transcripts.get('two', one), null);
});

test('a failure to transcribe says one short sentence and the way out that helps', () => {
  const way = (code: string) =>
    told({ state: 'failed', code, reason: 'Assim.' });
  assert.deepEqual(way('GROQ_LATE'), { reason: 'Assim.', way: 'again' });
  assert.deepEqual(way('GROQ_KEY_REFUSED').way, 'settings');
  assert.deepEqual(way('GROQ_TOO_LARGE').way, null);
  // The words of the runtime are not for here.
  assert.deepEqual(way('NOT_CONNECTED'), {
    reason: 'Não foi possível transcrever.',
    way: 'again',
  });
});

test('a long transcript has paragraphs between sentences, and no word of it changes', () => {
  const sentence =
    'O Sr. Balão passou na loja às 15h. e viu as estrelas de papel no balcão. ';
  const words = `${sentence.repeat(7)}Obrigada!`;
  const inWords = (pieces: { text: string }[][]) =>
    pieces.map((one) => one.map(({ text }) => text).join(' '));
  const found = inWords(paragraphsOf(sentencesOf(words)));
  assert.equal(found.length, 3);
  assert.equal(found.join(' '), words);
  // Never at the dot of "Sr.", and a short end is not alone.
  for (const one of found) assert.match(one, /^O Sr\. Balão/);
  assert.match(found.at(-1)!, /Obrigada!$/);
  assert.deepEqual(paragraphsOf(sentencesOf('')), []);

  // Parts with times can stop anywhere: a paragraph still ends with a sentence.
  const half = 'a'.repeat(100);
  const parts = [half, half, `${half}.`, half].map((text, start) => ({
    text,
    start,
  }));
  assert.deepEqual(
    paragraphsOf(parts).map((one) => one.length),
    [3, 1],
  );
  assert.deepEqual(
    [-1, 0.99, 1, 9].map((time) => pieceAt(parts, time)),
    [-1, 1, 1, 3],
  );
});

test('a received voice message is not heard only when the runtime says so, until it plays here', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const heard = new Heard();
  const player = new Player(sound as unknown as Sound, heard.add);
  const voiceWith = (id: string, row: object) =>
    message(id, {
      contentType: 'audioMessage',
      media: { voice: true },
      ...row,
    });
  const one = voiceWith('a', { heard: false });
  const of = (row: object) => heard.of('one', voiceWith('x', row));
  assert.deepEqual(
    [of({ heard: true }), of({ heard: false }), of({ status: 4 })],
    [true, false, null],
  );

  player.toggle(files, one, () => null);
  assert.equal(heard.of('one', one), false);
  await net.answer('a');
  emit('playing');
  assert.equal(heard.of('one', one), true);
  // The same message in another account is another one.
  assert.equal(heard.of('two', one), false);
  // Heard here, an own one is not heard by the other person.
  const own = voiceWith('b', { fromMe: true, status: 4 });
  heard.add('one', own);
  assert.equal(heard.of('one', own), null);
});

test('a voice message plays from the part that was clicked, also before its file came', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const player = new Player(sound as unknown as Sound);
  const one = voice('a');
  const from = (time: number) => player.playFrom(files, one, () => null, time);
  from(3);
  assert.equal(player.of('one', one.key)?.time, 3);
  await net.answer('a');
  // The sound started, and cannot be moved in yet.
  assert.equal(player.of('one', one.key)?.time, 3);
  emit('loadedmetadata');
  assert.equal(sound.currentTime, 3);
  sound.pause();
  from(0);
  assert.partialDeepStrictEqual(player.of('one', one.key), {
    time: 0,
    playing: true,
  });
});

test('an audio goes on from where it was left, until it was heard to its end', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const player = new Player(sound as unknown as Sound);
  const [a, b] = [voice('a'), voice('b')];
  const toggle = (one: Message) => player.toggle(files, one, () => null);
  toggle(a);
  await net.answer('a');
  sound.duration = 9;
  sound.currentTime = 4;

  // Recording, or a video, only pauses it.
  player.give({ pause: () => {} });
  assert.partialDeepStrictEqual(player.of('one', a.key), {
    playing: false,
    time: 4,
  });
  toggle(a);
  assert.partialDeepStrictEqual(player.of('one', a.key), {
    playing: true,
    time: 4,
  });

  // Another one has the player, and then none.
  toggle(b);
  assert.equal(player.leftAt('one', a), 4);
  assert.equal(player.leftAt('two', a), 0);
  player.stop();
  toggle(a);
  assert.equal(player.of('one', a.key)?.time, 4);
  sound.currentTime = 0;
  emit('loadedmetadata');
  assert.equal(sound.currentTime, 4);

  sound.currentTime = 9;
  emit('ended');
  assert.equal(player.leftAt('one', a), 0);
  // As an element that lets go of its file.
  sound.currentTime = 0;
  toggle(a);
  assert.equal(player.of('one', a.key)?.time, 0);
});

test('an audio plays on after its chat, and only its file stays', async () => {
  const net = pretend();
  const open = new OpenFiles(net.source);
  const say = (status: string) =>
    open.receive({
      type: 'status',
      account: 'one',
      status,
    } as unknown as BridgeEvent);
  say('connected');
  const { sound } = silence();
  const player = new Player(sound as unknown as Sound);
  const chat = {};
  const files = open.of('one', chat);
  const [a, b] = [voice('a'), voice('b')];
  const next = (key: string) => (key === a.key ? b : null);
  const drop = files.want(message('p'), 'image');
  player.toggle(files, a, next);
  await net.answer('p');
  await net.answer('a');
  assert.equal(net.alive.size, 2);

  open.of('one', {});
  drop();
  await settle();
  assert.deepEqual([...net.alive], [sound.src]);
  assert.equal(player.audio()?.playing, true);
  // The same message in another account is another one.
  assert.equal(player.of('two', a.key), null);
  // It is whole here, so it does not need the connection.
  say('offline');
  assert.equal(net.alive.size, 1);
  player.turn();
  player.turn();
  assert.equal(player.audio()?.playing, true);

  player.close();
  await settle();
  assert.equal(net.alive.size, 0);
});

test('a chat that is opened again says what plays next', () => {
  const { files } = start();
  const { sound, emit } = silence();
  const player = new Player(sound as unknown as Sound);
  const sights = new Sights();
  const [a, b] = [voice('a'), voice('b')];
  const enter = (...messages: Message[]) =>
    sights.enter({
      messages: () => messages,
      title: () => null,
      follow: () => () => {},
    });
  enter(a);
  player.toggle(files, a, sights.after);
  // The person left, came back, and only then the next one came.
  enter(b, a);
  emit('ended');
  assert.equal(player.audio()?.key, b.key);
});

test('without a connection the next voice message waits, and only a click plays it', async () => {
  const { net, files } = start();
  const { sound, emit } = silence();
  const player = new Player(sound as unknown as Sound);
  const [a, b, c] = [voice('a'), voice('b'), voice('c')];
  const next = (key: string) => (key === a.key ? b : key === b.key ? c : null);
  player.toggle(files, a, next);
  await net.answer('a');
  files.setConnected(false);
  emit('ended');
  assert.partialDeepStrictEqual(player.audio(), {
    key: b.key,
    playing: false,
    here: false,
  });
  player.turn();
  assert.equal(player.audio()?.playing, false);
  files.setConnected(true);
  await net.answer('b');
  assert.partialDeepStrictEqual(player.audio(), { playing: false, here: true });
  player.turn();
  assert.equal(player.audio()?.playing, true);

  // It goes while the file is on its way.
  emit('ended');
  assert.partialDeepStrictEqual(player.audio(), { key: c.key, playing: true });
  await net.answer('c', { code: 'NOT_CONNECTED' });
  assert.partialDeepStrictEqual(player.audio(), { key: c.key, playing: false });
  // Another failure is of the file.
  files.setConnected(false);
  files.setConnected(true);
  await net.answer('c', { code: 'MEDIA_GONE' });
  assert.equal(player.audio(), null);
});

test('voice messages begin at the speed of the settings, until another is chosen', () => {
  const { files } = start();
  const player = new Player(silence().sound as unknown as Sound);
  const play = (id: string) => {
    const one = voice(id);
    player.toggle(files, one, () => null);
    return player.of('one', one.key)?.rate;
  };
  player.settle(1.5);
  assert.equal(play('a'), 1.5);
  player.faster();
  // Another setting changed, and not this one.
  player.settle(1.5);
  assert.equal(play('b'), 2);
  player.settle(1);
  assert.equal(play('c'), 1);
});

/** How thick a shape is at each of its points, from left to right. */
function thickness(shape: string): number[] {
  const [upper, lower] = shape
    .slice(1, -1)
    .split(/L(?=[^L]*L[^L]*$)/)
    .map((side) =>
      [...side.matchAll(/(?:^|Q|L)([\d.]+) ([\d.]+)/g)].map(([, x, y]) => [
        Number(x),
        Number(y),
      ]),
    );
  assert.equal(upper!.length, lower!.length);
  return upper!.map(([x, y], index) => {
    const [under, yUnder] = lower!.at(-1 - index)!;
    assert.equal(x, under);
    // The same above and below the middle.
    assert.ok(Math.abs(y! + yUnder! - ribbon.height) < 0.011);
    assert.ok(y! >= 0 && x! <= ribbon.width);
    return yUnder! - y!;
  });
}

test('an audio is as thick as it is loud, and without levels it is the same all along', () => {
  const loud = thickness(shapeOf([0, 0, 0, 1, 1, 1, 0, 0, 0]));
  const middle = (loud.length - 1) / 2;
  assert.equal(Math.max(...loud), loud[middle]);
  // Silence is a line, not a gap.
  assert.ok(loud[4]! > 1 && loud[4]! < 2.5, `${loud[4]}`);
  assert.ok(loud[middle]! > 26);
  // What is half as loud is much less than half as thick.
  const half = thickness(shapeOf([1, 1, 1, 0.5, 0.5, 0.5]));
  assert.ok(half.at(-8)! < half[8]! * 0.45);

  const inside = thickness(shapeOf([])).slice(2, -2);
  assert.equal(new Set(inside.map((one) => one.toFixed(1))).size, 1);
  // What came says silence, and nobody made it louder.
  assert.ok(thickness(shapeOf([0, 0]))[middle]! < inside[0]!);
  // One level is enough, and a lens never goes out of the drawing.
  thickness(shapeOf([1]));
  thickness(shapeOf([1, 1], () => 99));
});

test('the words of an audio show in turn, the first at once, and none is lost', () => {
  const show = (text: string) => {
    const pieces = sentencesOf(text);
    const { first, total } = placesOf(pieces);
    return pieces.map((piece) => inTurn(piece.text, first.get(piece)!, total));
  };
  const long = 'Uma frase com seis palavras aqui. '.repeat(40).trim();
  for (const text of ['Oi!', 'Chego às seis. Guarda o livro?', long]) {
    const all = show(text);
    assert.equal(
      all.map((words) => words.map((one) => one.text).join('')).join(' '),
      text,
    );
    const times = all.flat().map(({ at }) => at);
    assert.equal(times[0], 0);
    assert.deepEqual(
      times,
      times.toSorted((one, other) => one - other),
    );
    assert.ok(times.at(-1)! <= 1);
  }
  // Each word has its own span only among the first ones.
  assert.ok(show(long).flat().length < 100);
  assert.equal(show(long).flat().at(-1)!.at, 1);
});

test('a sticker comes by its hash, and keeps less in memory than a chat', async () => {
  const net = pretend();
  const files = new Files(net.source, 'one', true, 10);
  const want = (sticker: string) =>
    files.wantAs(sticker, { sticker, show: 'image' });
  const drop = want('a');
  assert.deepEqual(net.asked[0]!.request, { sticker: 'a', show: 'image' });
  await net.answer('a', new Blob(['12345678']));
  drop();
  await settle();
  assert.equal(files.get('a')?.state, 'ready');
  want('b');
  await net.answer('b', new Blob(['12345678']));
  assert.equal(files.get('a'), null);
  assert.equal(net.alive.size, 1);
});
