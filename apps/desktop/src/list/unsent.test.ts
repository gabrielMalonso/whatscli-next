import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import { Writing } from '../conversation/writing.ts';
import { AllChats } from './all.ts';
import { ListModel } from './model.ts';
import { Pending } from './pending.ts';
import { Unsent } from './unsent.ts';

const now = new Date(2026, 11, 30, 12, 0);
const ago = (days: number) => now.getTime() / 1000 - days * 86_400;
type Row = {
  jid: string;
  at: number;
  archived?: boolean;
  unread?: boolean;
  pinnedAt?: number;
};

/** An account with these chats, and what is written in them. */
function account(rows: Row[], { away = '', kept = null as unknown } = {}) {
  let pages = 0;
  const call = async (command: ReadCommand): Promise<unknown> => {
    if (command.command !== 'chats') return [];
    pages++;
    return rows
      .filter(
        ({ archived = false, unread = false, pinnedAt }) =>
          (command.archived === undefined ||
            archived === (command.archived === true)) &&
          (!command.unread || unread) &&
          (!command.pinned || pinnedAt),
      )
      .toSorted((one, other) => other.at - one.at)
      .slice(command.offset, command.offset + command.limit)
      .map(({ at, unread = false, archived = false, ...row }) => ({
        ...row,
        unread,
        archived,
        activity: { timestamp: at },
        latestIncoming: null,
        lastMessage: {
          id: `${row.jid} ${at}`,
          fromMe: false,
          timestamp: at,
          contentType: 'conversation',
        },
      }));
  };
  const writing = new Writing(
    async () => null,
    async () => null,
    '12025550100',
  );
  writing.restore(kept);
  const pending = new Pending();
  const model = new ListModel(
    call,
    new People((_account, command) => call(command), '1'),
    () => now.getTime(),
    {
      until: ({ jids }) => (jids.includes(away) ? 5 : null),
      back: () => null,
      open: () => {},
      oldest: () => Infinity,
      unfolded: () => false,
      subscribe: () => () => {},
    },
    pending,
    undefined,
    new Unsent([writing]),
  );
  return { model, writing, pending, rows, pages: () => pages };
}

/** What stands in the list once everything is read, by the start of each address. */
async function shown(model: ListModel | AllChats): Promise<string[]> {
  for (let turn = 0; turn < 40; turn++) {
    void model.items;
    model.look(0, 12);
    await settle();
  }
  return names(model);
}
const names = (model: ListModel | AllChats): string[] =>
  model.items.map((item) =>
    item.type === 'chat'
      ? `${item.account ?? ''}${item.chat.jid.split('@')[0]}`
      : `# ${'text' in item ? item.text : item.key}`,
  );

test('a chat goes to the ones that wait only as the person leaves it, and back without its text', async () => {
  const { model, writing } = account([
    { jid: '1@lid', at: ago(0.1) },
    { jid: '2@lid', at: ago(0.2), unread: true },
    { jid: '3@g.us', at: ago(3) },
    { jid: '4@lid', at: ago(20) },
  ]);
  model.show();
  const before = [
    '# Esperando você',
    '2',
    '# Hoje',
    '1',
    '# Últimos 7 dias',
    '3',
    '# Mais antigas',
    '4',
  ];
  assert.deepEqual(await shown(model), before);
  model.openChat('3@g.us');
  writing.write('3@g.us', 'Levo o bolo');
  assert.deepEqual(await shown(model), before);
  model.openChat('4@lid');
  writing.write('4@lid', 'Oi');
  model.openChat('1@lid');
  assert.deepEqual(await shown(model), [
    '# Esperando você',
    '4',
    '3',
    '2',
    '# Hoje',
    '1',
  ]);
  const heading = model.items[0]!;
  assert.deepEqual('waiting' in heading && heading.waiting, {
    count: 3,
    more: false,
  });
  // Back there, nothing moves while the text is changed or erased.
  model.openChat('3@g.us');
  const there = ['# Esperando você', '4', '3', '2', '# Hoje', '1'];
  writing.write('3@g.us', 'Levo');
  assert.deepEqual(await shown(model), there);
  writing.write('3@g.us', '');
  assert.deepEqual(await shown(model), there);
  model.openChat('4@lid');
  assert.deepEqual(await shown(model), [
    '# Esperando você',
    '4',
    '2',
    '# Hoje',
    '1',
    '# Últimos 7 dias',
    '3',
  ]);
  // The one left last is the first.
  writing.write('2@lid', 'Já vou');
  model.openChat('1@lid');
  assert.deepEqual((await shown(model)).slice(0, 3), [
    '# Esperando você',
    '4',
    '2',
  ]);
});

test('an archived or old chat stands there too, without leaving the archived ones', async () => {
  const rows: Row[] = Array.from({ length: 250 }, (_, index) => ({
    jid: `${1000 + index}@g.us`,
    at: ago(index / 50),
  }));
  rows.push({ jid: 'old@lid', at: ago(300), archived: true });
  const kept = {
    drafts: [
      { jid: 'old@lid', text: 'Feliz aniversário' },
      { jid: '1240@g.us', text: 'Oi' },
      { jid: 'nobody@lid', text: 'Oi' },
    ],
  };
  const { model, writing, pages, pending } = account(rows, { kept });
  model.show();
  const top = ['# Esperando você', '1240', 'old', '# Hoje', '1000'];
  assert.deepEqual((await shown(model)).slice(0, 5), top);
  // The three lists of the screen, and every chat down to those.
  assert.equal(pages(), 6);
  assert.equal(model.rowOf('old@lid')!.archived, true);
  model.choose('archived');
  assert.deepEqual(await shown(model), ['# Mais antigas', 'old']);
  model.choose('all');
  assert.deepEqual((await shown(model)).slice(0, 5), top);

  // Archived where it stands, it is there at every moment.
  const chat = model.rowOf('1240@g.us')!;
  pending.ask({ key: 'k', kind: 'archived', value: true, chat });
  assert.deepEqual(names(model).slice(0, 5), top);
  assert.equal(model.rowOf('1240@g.us')!.archived, true);

  model.openChat('old@lid');
  writing.write('old@lid', '');
  model.openChat('1000@g.us');
  assert.deepEqual((await shown(model)).slice(0, 3), [
    '# Esperando você',
    '1240',
    '# Hoje',
  ]);
});

test('a pinned chat stays pinned, and one that is away stands there and not among those', async () => {
  const { model, writing } = account(
    [
      { jid: '1@lid', at: ago(0.1), pinnedAt: 5 },
      { jid: '2@lid', at: ago(0.2) },
    ],
    { away: '2@lid' },
  );
  model.show();
  assert.deepEqual(await shown(model), ['# Fixadas', '1', '# away']);
  for (const jid of ['1@lid', '2@lid']) {
    model.openChat(jid);
    writing.write(jid, 'Oi');
  }
  model.openChat('1@lid');
  const there = ['# Fixadas', '1', '# Esperando você', '2'];
  assert.deepEqual(await shown(model), there);
  model.openChat('2@lid');
  writing.write('2@lid', '');
  model.openChat('1@lid');
  assert.deepEqual(await shown(model), ['# Fixadas', '1', '# away']);
});

test('what was sent there goes to its own place at once', async () => {
  const { model, writing, rows } = account([
    { jid: '1@lid', at: ago(0.1) },
    { jid: '2@lid', at: ago(20), archived: true },
  ]);
  writing.write('2@lid', 'Oi');
  model.show();
  assert.deepEqual((await shown(model)).slice(0, 2), ['# Esperando você', '2']);
  model.openChat('2@lid');
  writing.write('2@lid', '');
  Object.assign(rows[1]!, { at: ago(0), archived: false });
  model.change();
  assert.deepEqual(await shown(model), ['# Hoje', '2', '1']);
});

test('with every account together, the ones left come before the ones that wait for an answer', async () => {
  const one = account([
    { jid: '1@lid', at: ago(0.1), unread: true },
    { jid: '2@lid', at: ago(9) },
  ]);
  const two = account([
    { jid: '2@lid', at: ago(0.05), unread: true },
    { jid: '3@g.us', at: ago(9) },
  ]);
  const list = new AllChats(
    new Map([
      ['a', one.model],
      ['b', two.model],
    ]),
  );
  list.show();
  await shown(list);
  list.openChat('a', '2@lid');
  one.writing.write('2@lid', 'Oi');
  list.openChat('b', '3@g.us');
  two.writing.write('3@g.us', 'Oi');
  const middle = await shown(list);
  assert.deepEqual(middle.slice(0, 4), ['# Esperando você', 'a2', 'b2', 'a1']);
  list.openChat('a', '1@lid');
  assert.deepEqual(await shown(list), [
    '# Esperando você',
    'b3',
    'a2',
    'b2',
    'a1',
  ]);
});

test('a message in an archived chat with something left there moves nothing, whether or not it leaves the archive', async () => {
  // "Manter conversas arquivadas" of WhatsApp, which decides what the runtime then says.
  for (const keep of [true, false]) {
    const { model, writing, rows } = account([
      { jid: '1@lid', at: ago(0.1) },
      { jid: '2@lid', at: ago(20), archived: true },
      { jid: '3@lid', at: ago(0.2), unread: true },
    ]);
    model.show();
    model.openChat('2@lid');
    writing.write('2@lid', 'Oi');
    model.openChat('1@lid');
    const there = ['# Esperando você', '2', '3', '# Hoje', '1'];
    assert.deepEqual(await shown(model), there);

    Object.assign(rows[1]!, { at: ago(0), unread: true, archived: keep });
    model.change();
    // In one row all along, while each of the lists hears of it.
    for (let turn = 0; turn < 40; turn++) {
      assert.deepEqual(names(model), there);
      model.look(0, 12);
      await settle();
    }
    const row = model.items[1]!;
    assert.ok(row.type === 'chat');
    assert.equal(row.chat.archived, keep);
    assert.equal(row.chat.unread, true);
    // Only one that left the archive also waits for an answer.
    assert.equal(row.waiting, keep ? undefined : true);

    model.openChat('2@lid');
    writing.write('2@lid', '');
    model.openChat('1@lid');
    assert.deepEqual(
      await shown(model),
      keep ? ['# Esperando você', '3', '# Hoje', '1'] : there,
    );
    model.choose('archived');
    assert.deepEqual(
      (await shown(model)).filter((name) => name === '2'),
      keep ? ['2'] : [],
    );
  }
});

test('an archived chat that stays open is read again after its text went', async () => {
  const { model, writing, rows } = account([
    { jid: '1@lid', at: ago(0.1) },
    { jid: '2@lid', at: ago(20), archived: true },
  ]);
  writing.write('2@lid', 'Oi');
  model.show();
  await shown(model);
  model.openChat('2@lid');
  writing.write('2@lid', '');
  // The answer comes while the person looks at it, and WhatsApp keeps the chat archived.
  Object.assign(rows[1]!, { at: ago(0), unread: true });
  model.change();
  // Asked for once, maybe before the list hears of the answer.
  model.seek('2@lid');
  assert.deepEqual(await shown(model), ['# Hoje', '1']);
  assert.equal(model.rowOf('2@lid')!.unread, true);
});

test('the order of the ones left is the same after the app opens again, also between accounts', async () => {
  const left = (jid: string, at: number) => ({
    kept: { drafts: [{ jid, text: 'Oi', left: at }] },
  });
  const rows = ['1', '2'].map((name) => ({ jid: `${name}@lid`, at: ago(1) }));
  const list = new AllChats(
    new Map([
      ['a', account(rows, left('1@lid', 2000)).model],
      ['b', account(rows, left('2@lid', 1000)).model],
    ]),
  );
  list.show();
  assert.deepEqual((await shown(list)).slice(0, 3), [
    '# Esperando você',
    'a1',
    'b2',
  ]);
});

test('with the list in the place of the open chat, that one was left', async () => {
  const { model, writing } = account([
    { jid: '1@lid', at: ago(0.1) },
    { jid: '2@lid', at: ago(20) },
  ]);
  model.show();
  // In a narrow window the list is there first.
  model.setAside(true);
  model.openChat('2@lid');
  model.setAside(false);
  writing.write('2@lid', 'Oi');
  const before = ['# Hoje', '1', '# Mais antigas', '2'];
  assert.deepEqual(await shown(model), before);
  model.setAside(true);
  const there = ['# Esperando você', '2', '# Hoje', '1'];
  // At once, before the list is drawn.
  assert.deepEqual(names(model), there);
  assert.equal(model.opened?.jid, '2@lid');
  // Back there, it stays until the person leaves it again.
  model.setAside(false);
  writing.write('2@lid', '');
  assert.deepEqual(await shown(model), there);
  model.setAside(true);
  assert.deepEqual(names(model), before);
});
