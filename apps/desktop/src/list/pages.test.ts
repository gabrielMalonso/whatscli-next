import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as rest } from 'node:timers/promises';
import type { ReadCommand } from '../bridge.ts';
import { EveryChat } from './every.ts';
import { Pages } from './pages.ts';
import { Pending } from './pending.ts';
import { readPage } from './rows.ts';

type Chat = { jid: string; at: number; archived: boolean; pinnedAt?: number };
type Held = { offset: number; reply: () => void; fail: () => void };

/** A runtime that answers when it is told to, with what was true as it was asked. */
function setup(count = 290) {
  const many = (whose: string): Chat[] =>
    Array.from({ length: count }, (_, index) => ({
      jid: `${whose}${index}@g.us`,
      at: 10_000 - index,
      archived: false,
    }));
  const world = {
    chats: many(''),
    /** This page is worked out only as it is answered. */
    late: null as number | null,
  };
  const listed = (from = 0, to = Infinity) =>
    world.chats
      .toSorted((a, b) => b.at - a.at)
      .slice(from, to)
      .map(({ jid, at, archived, pinnedAt }) => ({
        jid,
        archived,
        pinnedAt,
        activity: { timestamp: at },
        lastMessage: { id: 'last' },
      }));
  const held: Held[] = [];
  const asked: number[] = [];
  const call = (command: ReadCommand) => {
    assert.ok(command.command === 'chats');
    const { offset, limit } = command;
    const answer = () => listed(offset, offset + limit);
    const now = offset === world.late ? null : answer();
    asked.push(offset);
    return new Promise<unknown>((resolve, reject) =>
      held.push({
        offset,
        reply: () => resolve(now ?? answer()),
        fail: () => reject({ code: 'TIMEOUT', message: 'Demorou.' }),
      }),
    );
  };
  const pending = new Pending();
  const every = new EveryChat(call, pending);
  const open = () => every.open({ wanted: () => true, changed: () => {} });
  const answer = async () => {
    for (let one = held.shift(); one; one = held.shift()) {
      one.reply();
      await rest();
    }
  };
  const right = (pages: Pages, when: string) =>
    assert.deepEqual(
      pages.rows.map(({ jid, archived, pinnedAt }) => [
        jid,
        archived,
        pinnedAt !== null,
      ]),
      listed().map(({ jid, archived, pinnedAt }) => [
        jid,
        archived,
        pinnedAt !== undefined,
      ]),
      when,
    );
  /** Asked for by the person, and in effect. */
  const change = (index: number, kind: 'archived' | 'pinned') => {
    const [chat] = readPage(listed(index, index + 1)).rows;
    const key = `${kind} ${index}`;
    pending.ask({ key, kind, value: true, chat: chat! });
    Object.assign(
      world.chats[index]!,
      kind === 'archived' ? { archived: true } : { pinnedAt: 1 },
    );
    pending.settle(key);
  };
  return { world, many, held, asked, call, every, open, answer, right, change };
}

/** What happens while two pages are on their way, and the chats of both that it is about. */
const happenings: Record<string, (its: ReturnType<typeof setup>) => void> = {
  nothing: () => {},
  archive: ({ change }) =>
    [150, 250].forEach((index) => change(index, 'archived')),
  pin: ({ change }) => [150, 250].forEach((index) => change(index, 'pinned')),
  message: ({ world }) => void (world.chats[250]!.at = 20_000),
  'account dropped': ({ world, many, every, open }) => {
    every.drop();
    world.chats = many('other ');
    open();
  },
};

test('two pages on their way give the same as a fresh read, whatever happens and whichever answers first', async () => {
  for (const [name, happen] of Object.entries(happenings))
    for (const first of [0, 1])
      for (const failing of [null, 0, 1])
        for (const told of [true, false]) {
          const its = setup();
          const { asked, held, every, open, answer, right } = its;
          const when = `${name}, first ${first}, failing ${failing}, told ${told}`;
          let pages = open();
          held.shift()!.reply();
          await rest();
          assert.deepEqual(asked, [0, 100, 200]);
          const two = held.splice(0);
          happen(its);
          if (told) every.touch();
          for (const index of [first, 1 - first]) {
            if (index === failing) two[index]!.fail();
            else two[index]!.reply();
            await rest();
          }
          await answer();
          if (name === 'account dropped') pages = open();
          else if (told || failing === null) {
            assert.equal(pages.failed, null, when);
            // Nobody said yet that a message came.
            if (told || name !== 'message') right(pages, when);
          } else {
            assert.equal(pages.failed, 'Demorou.', when);
            assert.equal(pages.depth, 100 + 100 * failing, when);
            // The page that was ahead is not taken for the one that failed.
            pages.retry();
            await answer();
            if (name !== 'message') right(pages, when);
          }
          every.touch();
          await answer();
          assert.ok(pages.complete, when);
          right(pages, when);
        }
});

test('a chat that is deleted while two pages are on their way leaves no gap', async () => {
  for (const first of [0, 1]) {
    const { world, held, every, open, answer, right } = setup();
    const pages = open();
    held.shift()!.reply();
    await rest();
    const two = held.splice(0);
    // In the page ahead. One of the page before it stays until it is on screen, as any old row.
    world.chats.splice(250, 1);
    every.touch();
    two[first]!.reply();
    two[1 - first]!.reply();
    await rest();
    await answer();
    right(pages, `first ${first}`);
  }
});

test('no chat is lost when the runtime worked out the page ahead first, and one moved in between', async () => {
  const { world, held, every, open, answer, right } = setup(450);
  world.late = 100;
  const pages = open();
  held.shift()!.reply();
  await rest();
  world.chats[350]!.at = 20_000;
  await answer();
  every.touch();
  await answer();
  right(pages, 'after the change was told');
});

test('nothing is asked for ahead that the list does not need', async () => {
  for (const [count, reach, expected] of [
    [99, Infinity, [0]],
    [450, 1, [0]],
    [450, 150, [0, 100]],
    [450, 200, [0, 100]],
    [450, 201, [0, 100, 200]],
  ] as const) {
    const { asked, call, held, answer } = setup(count);
    const pages = new Pages(
      call,
      {},
      () => true,
      () => {},
    );
    pages.look(new Set(), reach);
    // Never more than one ahead.
    while (held.length) {
      assert.ok(held.length <= 2);
      held.shift()!.reply();
      await rest();
    }
    await answer();
    assert.deepEqual(asked, expected, `${count} chats, ${reach} rows`);
  }
});
