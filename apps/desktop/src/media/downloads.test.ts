import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readMessages } from '../conversation/message.ts';
import { Toasts } from '../toasts/toasts.ts';
import { Downloads } from './downloads.ts';
import { Saves } from './saves.ts';

const settle = () => new Promise(setImmediate);
const [photo] = readMessages(
  [{ id: 'a', contentType: 'imageMessage', media: {}, timestamp: 1 }],
  '12025550123@s.whatsapp.net',
) as [never];

function setup(t: TestContext, folders: (string | null)[] = []) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const asked: {
    ticket: string;
    reupload: boolean | undefined;
    ask: boolean;
    arrive: (bytes: number | null) => void;
    end: (saved: boolean) => void;
    fail: (error: object) => void;
  }[] = [];
  const stopped: string[] = [];
  const shown: string[] = [];
  const toasts = new Toasts();
  const saves = new Saves(
    (_account, ticket, { reupload }, { ask }, arrive) =>
      new Promise((end, fail) =>
        asked.push({ ticket, reupload, ask, arrive, end, fail }),
      ),
    (ticket) => stopped.push(ticket),
  );
  const downloads = new Downloads(saves, toasts, {
    show: async (tickets) => void shown.push(...tickets),
    choose: async () => folders.shift() ?? null,
  });
  return {
    asked,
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
