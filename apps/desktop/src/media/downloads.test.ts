import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readMessages } from '../conversation/message.ts';
import { Toasts } from '../toasts/toasts.ts';
import { Downloads } from './downloads.ts';
import { Saves } from './saves.ts';

/** One file for each letter, but a text for "x". */
const several = (ids: string) =>
  readMessages(
    [...ids].map((id) => ({
      id,
      timestamp: 1,
      ...(id === 'x'
        ? { contentType: 'conversation', text: 'Oi' }
        : { contentType: 'documentMessage', media: { fileName: `${id}.pdf` } }),
    })),
    '12025550123@s.whatsapp.net',
  );
const settle = () => new Promise(setImmediate);
const [photo] = readMessages(
  [{ id: 'a', contentType: 'imageMessage', media: {}, timestamp: 1 }],
  '12025550123@s.whatsapp.net',
) as [never];

function setup(
  t: TestContext,
  folders: (string | null)[] = [],
  /** Whether the person chooses one for several, each time. */
  places: (true | null)[] = [],
) {
  const world = { held: false };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const asked: {
    ticket: string;
    of: string;
    reupload: boolean | undefined;
    ask: boolean;
    folder: string | null;
    arrive: (bytes: number | null) => void;
    end: (saved: boolean) => void;
    fail: (error: object) => void;
  }[] = [];
  const stopped: string[] = [];
  const shown: string[] = [];
  const toasts = new Toasts();
  const saves = new Saves(
    (_account, ticket, { messageId: of, reupload }, { ask, folder }, arrive) =>
      new Promise((end, fail) =>
        asked.push({ ticket, of, reupload, ask, folder, arrive, end, fail }),
      ),
    (ticket) => stopped.push(ticket),
  );
  const downloads = new Downloads(saves, toasts, {
    show: async (tickets) => void shown.push(...tickets),
    choose: async () => folders.shift() ?? null,
    place: async (_ticket, ask) => (ask ? (places.shift() ?? null) : false),
    hold: (waits) => void (world.held = waits),
  });
  return {
    world,
    asked,
    startAll: (ids: string, how?: { ask: boolean }) =>
      void downloads.startAll('1', several(ids), how),
    /** The one on its way comes, or fails with this code. */
    ends: async (code?: string) => {
      if (code) asked.at(-1)!.fail({ code, message: 'Fictional' });
      else asked.at(-1)!.end(true);
      await settle();
    },
    stopped,
    shown,
    start: (how?: { ask: boolean }) => void downloads.start('1', photo, how),
    pass: (ms: number) => t.mock.timers.tick(ms),
    said: () =>
      toasts
        .snapshot()
        .map(({ kind, text, action }) => [kind, text, action?.label]),
    act: () => toasts.snapshot().at(-1)!.action!.run(),
  };
}

test('a file that came is said once, with what shows it in its folder', async (t) => {
  const { asked, shown, start, pass, said, act } = setup(t);
  start();
  start();
  assert.equal(asked.length, 1);
  asked[0]!.arrive(0);
  pass(999);
  assert.deepEqual(said(), []);
  pass(1);
  assert.deepEqual(said(), [['busy', 'Baixando a foto…', 'Cancelar']]);
  asked[0]!.end(true);
  await settle();
  assert.deepEqual(said(), [['done', 'Foto baixada', 'Mostrar']]);
  act();
  assert.deepEqual(shown, [asked[0]!.ticket]);
  assert.deepEqual(said(), []);
});

test('nothing is said while a place is asked for, nor of what the person gave up', async (t) => {
  const { asked, stopped, start, pass, said, act } = setup(t);
  start({ ask: true });
  pass(5000);
  assert.deepEqual(said(), []);
  asked[0]!.end(false);
  await settle();
  assert.deepEqual(said(), []);

  // Once there is a place, it is as any other.
  start({ ask: true });
  pass(5000);
  asked[1]!.arrive(0);
  pass(999);
  assert.deepEqual(said(), []);
  pass(1);
  assert.equal(said().length, 1);
  asked[1]!.end(false);
  await settle();
  assert.deepEqual(said(), []);

  start();
  asked[2]!.arrive(7);
  pass(1000);
  act();
  assert.deepEqual(stopped, [asked[2]!.ticket]);
  asked[2]!.fail({ code: 'CANCELLED' });
  await settle();
  assert.deepEqual(said(), []);
});

test('each failure offers what can still bring the file, and a new try takes its words back', async (t) => {
  const { asked, start, said, act } = setup(t);
  const fails = async (code: string, message = 'Fictional') => {
    asked.at(-1)!.fail({ code, message });
    await settle();
  };
  start({ ask: true });
  await fails('NOT_CONNECTED');
  assert.deepEqual(said(), [
    ['error', 'Não foi possível baixar.', 'Tentar de novo'],
  ]);
  // From the arrow too, without the click on the toast. It asks for the place again.
  start();
  assert.deepEqual(said(), []);
  await fails('MEDIA_EXPIRED');
  assert.deepEqual(said(), [['error', 'Fictional', 'Pedir ao celular']]);
  act();
  assert.deepEqual(
    asked.map(({ reupload, ask }) => [reupload, ask]),
    [
      [false, true],
      [false, true],
      [true, true],
    ],
  );
  await fails('MEDIA_GONE');
  assert.deepEqual(said(), [['error', 'Fictional', undefined]]);
});

test('without its folder it goes on once the person chose another', async (t) => {
  const { asked, start, said, act } = setup(t, [null, 'Exames']);
  start();
  asked[0]!.fail({ code: 'SAVE_FOLDER', message: 'Fictional' });
  await settle();
  const trouble = [['error', 'Fictional', 'Mudar pasta']];
  assert.deepEqual(said(), trouble);
  act();
  await settle();
  assert.deepEqual(said(), trouble);
  assert.equal(asked.length, 1);
  act();
  await settle();
  assert.equal(asked.length, 2);
  assert.deepEqual(said(), []);
});

test('several come one at a time, in order, and are said once, with all of them to show', async (t) => {
  const { world, asked, shown, startAll, ends, pass, said, act } = setup(t);
  startAll('axbc');
  await settle();
  asked[0]!.arrive(0);
  pass(1000);
  assert.deepEqual(said(), [['busy', 'Baixando 1 de 3…', 'Cancelar']]);
  assert.equal(world.held, true);
  await ends();
  assert.deepEqual(said(), [['busy', 'Baixando 2 de 3…', 'Cancelar']]);
  await ends();
  // The last one waits for nobody.
  assert.equal(world.held, false);
  await ends();
  assert.deepEqual(
    asked.map(({ of }) => of),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(said(), [['done', '3 arquivos baixados', 'Mostrar']]);
  act();
  assert.deepEqual(
    shown,
    asked.map(({ ticket }) => ticket),
  );
});

test('"Cancelar" keeps what came and asks for no other', async (t) => {
  const { world, asked, stopped, startAll, ends, pass, said, act } = setup(t);
  startAll('abc');
  await settle();
  await ends();
  asked[1]!.arrive(7);
  pass(1000);
  act();
  await ends('CANCELLED');
  assert.deepEqual(stopped, [asked[1]!.ticket]);
  assert.equal(asked.length, 2);
  assert.equal(world.held, false);
  assert.deepEqual(said(), [['done', '1 arquivo baixado', 'Mostrar']]);
});

test('those that failed are tried again without the others, and the phone is asked only on its button', async (t) => {
  const { asked, shown, startAll, ends, said, act } = setup(t);
  startAll('abcd');
  await settle();
  await ends();
  await ends('MEDIA_EXPIRED');
  await ends('NOT_CONNECTED');
  await ends('MEDIA_GONE');
  assert.deepEqual(said(), [['warning', '3 de 4 falharam', 'Tentar de novo']]);
  act();
  await settle();
  await ends('MEDIA_EXPIRED');
  await ends();
  assert.deepEqual(said(), [['warning', '1 de 4 expirou', 'Pedir ao celular']]);
  act();
  await settle();
  await ends();
  assert.deepEqual(
    asked.map(({ of, reupload }) => [of, reupload]),
    [
      ['a', false],
      ['b', false],
      ['c', false],
      ['d', false],
      ['b', false],
      ['c', false],
      ['b', true],
    ],
  );
  assert.deepEqual(said(), [['done', '3 de 4 arquivos baixados', 'Mostrar']]);
  act();
  assert.equal(shown.length, 3);
});

test('without the folder none of the others is asked for, and all go on in another', async (t) => {
  const { asked, startAll, ends, said, act } = setup(t, [null, 'Exames']);
  startAll('abc');
  await settle();
  await ends();
  await ends('SAVE_FOLDER');
  const trouble = [['warning', 'Fictional', 'Mudar pasta']];
  assert.equal(asked.length, 2);
  assert.deepEqual(said(), trouble);
  act();
  await settle();
  assert.deepEqual(said(), trouble);
  act();
  await settle();
  await ends();
  await ends();
  assert.deepEqual(
    asked.map(({ of }) => of),
    ['a', 'b', 'b', 'c'],
  );
  assert.deepEqual(said(), [['done', '3 arquivos baixados', 'Mostrar']]);
});

test('the place of several is asked once, and giving it up brings nothing', async (t) => {
  const { asked, startAll, ends, said } = setup(t, [], [null, true]);
  startAll('ab', { ask: true });
  await settle();
  assert.equal(asked.length, 0);
  startAll('ab', { ask: true });
  await settle();
  await ends();
  await ends();
  const [folder] = asked.map((one) => one.folder);
  assert.ok(folder);
  assert.deepEqual(
    asked.map(({ ask, folder }) => [ask, folder]),
    [
      [false, folder],
      [false, folder],
    ],
  );
  assert.equal(said().length, 1);
});

test('a new try goes to the folder that was chosen, unless nothing could be written there', async (t) => {
  const { asked, startAll, ends, said, act } = setup(t, [], [true, null, true]);
  startAll('abc', { ask: true });
  await settle();
  await ends();
  await ends('MEDIA_EXPIRED');
  await ends();
  act();
  await settle();
  assert.equal(asked[3]!.folder, asked[0]!.folder);
  await ends('SAVE_FAILED');
  const trouble = [['warning', 'Fictional', 'Tentar de novo']];
  assert.deepEqual(said(), trouble);
  // They gave the place up, so what was said is still so.
  act();
  await settle();
  assert.deepEqual(said(), trouble);
  act();
  await settle();
  assert.notEqual(asked[4]!.folder, asked[0]!.folder);
  await ends();
  assert.deepEqual(said(), [['done', '3 arquivos baixados', 'Mostrar']]);
});
