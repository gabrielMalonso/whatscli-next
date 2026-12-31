import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Search } from './search.ts';
import { PageWords } from './words.ts';

const page = (str: string) =>
  new PageWords([
    { str, hasEOL: false, transform: [12, 0, 0, 12, 0, 0], width: 100 },
  ]);
/** A search in pages that come only when they are asked to. */
function slow(texts: readonly string[], most?: number) {
  const asked: number[] = [];
  const waiting: (() => void)[] = [];
  const search = new Search(
    texts.length,
    (number) => {
      asked.push(number);
      return new Promise((done, fail) =>
        waiting.push(() =>
          texts[number] === 'bad'
            ? fail(new Error('A bad page'))
            : done(page(texts[number]!)),
        ),
      );
    },
    most,
  );
  const come = async (count = 1) => {
    for (let one = 0; one < count; one++) {
      waiting.shift()!();
      // On a busy machine it rests before it asks for the next one. A stopped one never asks.
      for (let step = 0; step < 50; step++) {
        await new Promise((done) => setTimeout(done, 1));
        if (waiting.length || search.snapshot().state === 'done') break;
      }
    }
  };
  const seen = () => {
    const { hits, current, state } = search.snapshot();
    return {
      state,
      pages: hits.map((hit) => hit.page),
      at: current ? hits.indexOf(current) : null,
    };
  };
  return { search, asked, come, seen };
}
const start = { page: 0, from: 0 };

test('the first hit shows before the end, from the page on screen on, in the order of the document', async () => {
  const { search, asked, come, seen } = slow(['um um', 'dois', 'um', 'um']);
  const over = search.write('UM', { page: 2, from: 0 });
  await come();
  assert.deepEqual(seen(), { state: 'reading', pages: [2], at: 0 });
  await come(3);
  await over;
  assert.deepEqual(asked, [2, 3, 0, 1]);
  assert.deepEqual(seen(), { state: 'done', pages: [0, 0, 2, 3], at: 2 });
  search.go(1);
  search.go(1);
  assert.equal(seen().at, 0);
  search.go(-1);
  assert.equal(seen().at, 3);
});

test('who goes on to the next one while it reads stays there', async () => {
  const { search, come, seen } = slow(['um', 'um um', 'um']);
  const over = search.write('um', { page: 1, from: 0 });
  await come();
  search.go(1);
  await come(2);
  await over;
  assert.deepEqual(seen(), { state: 'done', pages: [0, 1, 1, 2], at: 2 });
});

test('it stops when something else is written, or it is closed', async () => {
  const { search, asked, come, seen } = slow(['um', 'dois', 'dois', 'dois']);
  void search.write('um', start);
  void search.write('dois', start);
  await come(2);
  // Only the last one goes on.
  assert.deepEqual(asked, [0, 0, 1]);
  search.stop();
  await come();
  assert.deepEqual(asked, [0, 0, 1]);
  await search.write('  ', start);
  assert.deepEqual(seen(), { state: 'idle', pages: [], at: null });
});

test('a hit before the place where it began counts too', async () => {
  const { search, come, seen } = slow(['um dois']);
  const over = search.write('um', { page: 0, from: 3 });
  await come();
  await over;
  assert.deepEqual(seen(), { state: 'done', pages: [0], at: 0 });
  // The person can have scrolled away from the only one.
  const { steps } = search.snapshot();
  search.go(1);
  assert.notEqual(search.snapshot().steps, steps);
  assert.equal(seen().at, 0);
});

test('a document without words is told from one without hits, and a bad page stops nothing', async () => {
  for (const [texts, isBlank] of [
    [['', ' ', 'bad'], true],
    [['', 'bad', 'dois'], false],
  ] as const) {
    const { search, come } = slow(texts);
    const over = search.write('um', start);
    await come(3);
    await over;
    assert.equal(search.snapshot().isBlank, isBlank);
    assert.deepEqual(search.snapshot().hits, []);
  }
});

test('it ends once there are more hits than anybody goes through', async () => {
  const { search, asked, come } = slow(['um um', 'um um', 'um'], 3);
  const over = search.write('um', start);
  await come(2);
  await over;
  assert.deepEqual(asked, [0, 1]);
  const { hits, isCut, state } = search.snapshot();
  assert.deepEqual([hits.length, isCut, state], [3, true, 'done']);
});
