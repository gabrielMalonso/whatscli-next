import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { Call } from '../bridge.ts';
import { goSince } from '../calendar/past.ts';
import { History } from './history.ts';
import { People } from './people.ts';
import { answerFrom } from './runtime.fixture.ts';

/**
 * Random orders of messages arriving, going away, older history appearing, scrolling back, seeking,
 * going to a day and back to the present, closing and slow or failed reads. The seed is fixed, so a run repeats; a failure prints the
 * shortest sequence that breaks a rule. Try others with
 *
 *   SEQUENCE_SEED=7 SEQUENCE_RUNS=5000 node --test src/conversation/history.sequences.test.ts
 */
const options = {
  seed: Number(process.env.SEQUENCE_SEED ?? 20261228),
  numRuns: Number(process.env.SEQUENCE_RUNS ?? 300),
};
const jid = '12025550101@s.whatsapp.net';
const pageSize = 100;

const step = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant('arrive' as const),
      // Some bursts are longer than a page.
      count: fc.constantFrom(1, 2, 30, 99, 100, 101, 230),
    }),
  },
  // A history sync brings what is older than everything.
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant('sync' as const),
      count: fc.constantFrom(1, 50, 150),
    }),
  },
  // A tick or a reaction.
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('touch' as const), at: fc.nat() }),
  },
  // The person cleared some: no other change of the runtime takes rows out.
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant('remove' as const),
      at: fc.nat(),
      count: fc.constantFrom(1, 3, 120),
    }),
  },
  // From the calendar, to any second.
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('day' as const), at: fc.nat() }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('newer' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('present' as const) }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('change' as const) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('older' as const) }) },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('seek' as const), at: fc.nat() }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('scroll' as const), at: fc.nat() }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('close' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('open' as const) }) },
  // The runtime gives this many of the answers it owes, or refuses them.
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constant('answer' as const),
      count: fc.integer({ min: 1, max: 6 }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('fail' as const) }) },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

const turn = async () => {
  for (let count = 0; count < 20; count++) await Promise.resolve();
};

const base = 1_700_000_000;
/** So many messages have the same second. */
const together = 3;

async function play(steps: readonly Step[], start: number) {
  let [newest, oldest] = [0, 0];
  const row = (index: number) => ({
    jid,
    id: `m${index}`,
    fromMe: false,
    participant: null,
    timestamp: base + Math.floor(index / together),
    contentType: 'conversation',
    text: 'primeira versão',
  });
  /** Newest first, as the runtime lists them. */
  let rows: ReturnType<typeof row>[] = [];
  const arrive = (count: number) => {
    for (let index = 0; index < count; index++) rows = [row(newest++), ...rows];
  };
  arrive(start);

  let isOpen = true;
  const owed: { reply: () => void; fail: () => void }[] = [];
  const call: Call = (_account, command) => {
    if (command.command === 'chat')
      return Promise.resolve({ jid, name: null, archived: null });
    if (command.command !== 'messages' && command.command !== 'messages-since')
      return Promise.resolve([]);
    // The answer is what the runtime had when it was asked.
    const page = answerFrom(rows, command);
    return new Promise((reply, fail) =>
      owed.push({
        reply: () => reply(page),
        fail: () => fail({ code: 'TIMEOUT', message: 'Demorou.' }),
      }),
    );
  };
  const history = new History(call, new People(call, '1'), '1', jid);
  const answer = async (count: number) => {
    for (let index = 0; index < count && owed.length; index++) {
      owed.shift()!.reply();
      await turn();
    }
  };
  const quiet = async () => {
    await answer(Infinity);
    await turn();
  };

  const check = () => {
    const { messages, recent, hasNewer } = history.snapshot();
    const place = new Map(rows.map(({ id }, index) => [id, index]));
    // No message twice, none out of order, and none missing between two on screen. One that went
    // away can still be there until it is read again.
    for (const list of [messages, recent]) {
      assert.equal(new Set(list.map(({ key }) => key)).size, list.length);
      const order = list
        .map(({ id }) => place.get(id!))
        .filter((at) => at !== undefined);
      for (const [index, at] of order.entries())
        if (index)
          assert.equal(at, order[index - 1]! + 1, 'a gap or a repetition');
    }
    if (!hasNewer) assert.deepEqual(messages, recent);
  };

  void history.refresh();
  let turns = 0;
  for (const action of steps) {
    const { messages } = history.snapshot();
    if (action.do === 'arrive') arrive(action.count);
    else if (action.do === 'sync')
      for (let index = 0; index < action.count; index++)
        rows = [...rows, row(--oldest)];
    else if (action.do === 'touch') {
      const at = action.at % Math.max(1, rows.length);
      if (rows[at]) rows = rows.with(at, { ...rows[at], text: 'mudou' });
    } else if (action.do === 'change') {
      if (isOpen) void history.refresh();
    } else if (action.do === 'remove') {
      const at = action.at % Math.max(1, rows.length);
      rows = rows.toSpliced(at, action.count);
    } else if (action.do === 'older') history.ask('hasOlder');
    else if (action.do === 'newer') history.ask('hasNewer');
    else if (action.do === 'present') history.present();
    else if (action.do === 'day') {
      const second = rows[action.at % Math.max(1, rows.length)]?.timestamp;
      if (second) goSince(history, second);
    } else if (action.do === 'seek') {
      const sought = rows[action.at % Math.max(1, rows.length)]?.id;
      if (sought) history.seek(sought, ++turns);
    } else if (action.do === 'scroll') {
      const key = messages[action.at % Math.max(1, messages.length)]?.key;
      history.keep(
        key ? { key, bottom: 0, leftAt: null, first: null, last: null } : null,
      );
    } else if (action.do === 'close') {
      isOpen = false;
      history.setOpen(false);
    } else if (action.do === 'open') {
      isOpen = true;
      history.setOpen(true);
      void history.refresh();
    } else if (action.do === 'fail') owed.shift()?.fail();
    else await answer(action.count);
    await turn();
    check();
  }

  // The runtime answers everything, and the chat is read once more.
  await quiet();
  history.setOpen(true);
  void history.refresh();
  await quiet();
  check();
  history.present();
  let view = history.snapshot();
  assert.equal(view.problem, null);
  assert.equal(view.reading, null);
  assert.equal(view.messages[0]?.id, rows[0]?.id, 'it shows the newest');
  const shown = history.place?.key;
  // One that went away far from there can still be known.
  const listed = () => {
    const left = new Set<unknown>(rows.map(({ id }) => id));
    return history.snapshot().messages.filter(({ id }) => left.has(id));
  };
  for (const [index, message] of listed().entries())
    if (index < pageSize || message.key === shown)
      assert.equal(message.text, rows[index]!.text, 'an old version');

  // Going back always gets further, until there is nothing before, also when what arrived
  // and was not read yet moves everything by almost a page.
  if (view.hasOlder) arrive(95);
  let startsOver = 0;
  while (view.hasOlder) {
    const before = view.messages.length;
    history.ask('hasOlder');
    await quiet();
    check();
    view = history.snapshot();
    // Without anything left of what it knew, it starts over, once.
    const startedOver = view.messages.length <= before && view.hasOlder;
    if (startedOver) assert.equal(startsOver++, 0, 'stuck');
  }
  // What the person looks at is read again with the newest ones.
  const last = listed().at(-1);
  if (last) {
    history.keep({
      key: last.key,
      bottom: 0,
      leftAt: null,
      first: null,
      last: null,
    });
    rows = rows.with(-1, { ...rows.at(-1)!, text: 'mudou de novo' });
  }
  void history.refresh();
  await quiet();
  assert.equal(listed().at(-1)?.text, rows.at(-1)?.text);
  assert.equal(listed().length, rows.length, 'it says there is no more');
  check();

  if (rows.length) {
    history.seek(rows.at(-1)!.id, turns + 1);
    await quiet();
    assert.ok(history.snapshot().target, 'a message in the chat is found');
  }
}

test('no order of events repeats, skips or mixes messages of a chat', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(step, { maxLength: 30, size: 'max' }),
      fc.constantFrom(0, 1, 99, 100, 101, 250, 420),
      play,
    ),
    options,
  );
});
