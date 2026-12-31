import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Doings } from '../actions/doing.ts';
import type { ActionCommand } from '../bridge.ts';
import { problemsOf, undoOf, wordOf } from '../toasts/heard.ts';
import { newFavoring } from './favoring.ts';

const account = '12025550100';
const sha256 = 'a'.repeat(64);
const done = { appStateResponse: { status: 'version-matched' } };
const refused = (reason: string | null, code = 'PRECONDITION_FAILED') => ({
  code,
  reason,
  sent: 'no',
});

function setup() {
  const asked: ActionCommand[] = [];
  const answers: ((answer: { gives: unknown } | { fails: unknown }) => void)[] =
    [];
  const read: string[] = [];
  const doing = new Doings((_account, command) => {
    asked.push(command);
    return new Promise((resolve, reject) =>
      answers.push((answer) =>
        'gives' in answer ? resolve(answer.gives) : reject(answer.fails),
      ),
    );
  }).of(account);
  const favoring = newFavoring(account, doing, async (_account, command) => {
    read.push(command.command);
    if (read.length === 1) throw new Error('offline');
    return { reason: read.length === 2 ? 'not-connected' : null };
  });
  return {
    asked,
    read,
    favoring,
    doing,
    heart: () => favoring.snapshot().get(sha256)?.value,
    values: () => asked.map((command) => 'value' in command && command.value),
    async answer(answer: Parameters<(typeof answers)[number]>[0]) {
      answers.shift()!(answer);
      await settle();
    },
  };
}

test('a heart lights with the click, and stays until what shows it was read again', async () => {
  const { favoring, heart, asked, answer, doing } = setup();
  let read = () => {};
  const told: unknown[] = [];
  favoring.watch((...what) => {
    told.push(what);
    return new Promise<void>((resolve) => (read = resolve));
  });
  favoring.set(sha256, true);
  assert.equal(heart(), true);
  assert.equal(told.length, 0);
  await answer({ gives: done });
  // The runtime could still answer as before.
  assert.equal(heart(), true);
  assert.deepEqual(told, [[sha256, true]]);
  read();
  await settle();
  assert.equal(heart(), undefined);
  const [{ key, ...command }] = asked as [ActionCommand];
  assert.match(key, /^whatscli-desktop-/);
  assert.deepEqual(command, {
    command: 'favorite-sticker',
    value: true,
    sticker: sha256,
  });
  // The heart says it.
  assert.equal(wordOf(doing), null);
});

test('a refusal, or no proof, takes the heart back, says so and asks nothing again', async () => {
  for (const [end, words] of [
    [{ fails: refused('sticker-not-kept') }, /^Não deu para adicionar .*guard/],
    [{ fails: refused('connection-not-open') }, /sem conexão/],
    [{ fails: refused('recipient-not-allowed') }, /só mexe em uma/],
    [
      { fails: refused(null, 'INVALID_ARGUMENT') },
      /esta conta precisa ser atualizada/,
    ],
    [{ fails: { code: 'TIMEOUT', sent: 'unknown' } }, /^Sem confirmação/],
    [
      { gives: { appStateResponse: { status: 'response-received' } } },
      /^Sem confirmação ao adicionar/,
    ],
  ] as const) {
    const { favoring, heart, asked, answer, doing } = setup();
    favoring.set(sha256, true);
    await answer(end);
    assert.equal(heart(), undefined);
    assert.match(problemsOf(doing)[0]!, words);
    assert.equal(asked.length, 1);
  }
});

test('one taken out can be put back, and what was said goes when it did not happen', async () => {
  const { favoring, heart, values, answer, doing } = setup();
  favoring.set(sha256, false);
  assert.equal(wordOf(doing), 'Figurinha tirada das favoritas');
  undoOf(doing)!();
  assert.equal(heart(), true);
  // It waits for the one before.
  assert.deepEqual(values(), [false]);
  await answer({ gives: done });
  assert.deepEqual(values(), [false, true]);
  await answer({ gives: done });
  assert.equal(heart(), undefined);
  favoring.set(sha256, false);
  await answer({ fails: refused('sticker-link-missing') });
  assert.equal(wordOf(doing), null);
  assert.equal(problemsOf(doing).length, 1);
});

test('of many clicks only the last one waits, and each request has a key of its own', async () => {
  const { favoring, asked, values, heart, answer, doing } = setup();
  for (const value of [true, false, true, false]) favoring.set(sha256, value);
  assert.equal(doing.waiting, 1);
  await answer({ gives: done });
  assert.deepEqual(values(), [true, false]);
  assert.equal(doing.waiting, 1);
  await answer({ gives: done });
  assert.equal(heart(), undefined);
  assert.equal(doing.waiting, 0);
  assert.equal(new Set(asked.map(({ key }) => key)).size, 2);
  // Back to how it was before the first one was refused: nothing more to ask.
  for (const value of [true, false]) favoring.set(sha256, value);
  await answer({ fails: refused('sticker-not-kept') });
  assert.equal(asked.length, 3);
  assert.equal(heart(), undefined);
});

test('the favorites are asked for once, and again only while it could not be', async () => {
  const { favoring, read } = setup();
  for (let turn = 0; turn < 5; turn++) {
    favoring.learn();
    await settle();
  }
  assert.deepEqual(read, ['stickers', 'stickers', 'stickers']);
});
