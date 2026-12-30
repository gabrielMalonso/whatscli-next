import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import { AllChats } from './all.ts';
import { ListModel } from './model.ts';
import { Pending } from './pending.ts';
import type { ChatRow } from './rows.ts';

const now = new Date(2026, 11, 29, 12, 0);
const day = 86_400;
const ago = (days: number) => now.getTime() / 1000 - days * day;

type Said = {
  by: 'person' | 'owner' | 'agent';
  type?: string | null;
  stub?: number;
  deleted?: true;
};
type Row = {
  jid: string;
  at: number | null;
  /** A reaction moved the chat then, after its last message. */
  movedAt?: number;
  /** What an agent named when it sent, if not the address of the row. */
  sentTo?: string;
  /** An agent only marked it read. */
  marked?: true;
  /** Newest first. */
  said: Said[];
  pinnedAt?: number;
  archived?: null;
  /** Unread if nobody says, or null when the runtime does not know. */
  unread?: boolean | null;
};
const them: Said = { by: 'person' };
const me: Said = { by: 'owner' };
const agent: Said = { by: 'agent' };
const pin: Said = { by: 'owner', type: 'pinInChatMessage' };
const reaction: Said = { by: 'person', type: 'reactionMessage' };

/** An account with these chats, whose reads of messages and of what agents sent can fail. */
function account(
  rows: Row[],
  /** When each chat that is away comes back. */
  away: ReadonlyMap<string, number> = new Map(),
  /** When the time of each one that came back came. */
  back: ReadonlyMap<string, number> = new Map(),
  pending?: Pending,
) {
  /** What was opened in its list. */
  const opened: string[] = [];
  /** `holds`: the second page of the chats is refused. */
  /** `pages`: how many of the whole list were asked for. */
  const state = { refuses: '', reads: 0, holds: false, pages: 0 };
  const id = (row: Row, index: number) =>
    `${row.jid} ${row.said.length - index}`;
  const call = async (command: ReadCommand): Promise<unknown> => {
    if (
      command.command === state.refuses ||
      (state.holds && command.command === 'chats' && command.offset)
    )
      throw new Error('Demorou.');
    if (command.command === 'chats' && !command.unread && !command.pinned)
      state.pages++;
    if (command.command === 'chats')
      return rows
        .filter(
          ({ pinnedAt, unread = true }) =>
            (!command.pinned || pinnedAt) && (!command.unread || unread),
        )
        .toSorted((a, b) => (b.movedAt ?? b.at ?? 0) - (a.movedAt ?? a.at ?? 0))
        .slice(command.offset, command.offset + command.limit)
        .map((row) => {
          // As the runtime does it: no reactions and no notices but the one of a pin.
          const last = row.said.findIndex(
            ({ type, stub }) => type !== 'reactionMessage' && !stub,
          );
          return {
            jid: row.jid,
            ...(row.pinnedAt && { pinnedAt: row.pinnedAt }),
            archived: row.archived === null ? null : false,
            unread: row.unread === undefined ? true : row.unread,
            activity: { timestamp: row.movedAt ?? row.at },
            contact: row.sentTo && {
              phone: `+${row.sentTo.split('@')[0]}`,
              mapping: 'known',
            },
            lastMessage: {
              id: id(row, last),
              fromMe: row.said[last]!.by !== 'person',
              timestamp: row.at,
              contentType: row.said[last]!.type ?? 'conversation',
            },
          };
        });
    if (command.command === 'messages') {
      state.reads++;
      const row = rows.find(({ jid }) => jid === command.jid)!;
      return row.said
        .map(({ by, type = 'conversation', stub, deleted }, index) => ({
          id: id(row, index),
          jid: row.jid,
          fromMe: by !== 'person',
          contentType: deleted ? null : type,
          stubType: stub ?? null,
          ...(deleted && { deletion: { source: 'revoke' } }),
          ...(type === 'pinInChatMessage' && { pin: { value: true } }),
        }))
        .slice(command.offset, command.offset + command.limit);
    }
    if (command.command === 'events')
      return command.after
        ? []
        : rows.flatMap((row) => [
            ...(row.marked
              ? [
                  {
                    sequence: 1,
                    data: {
                      key: 'agente',
                      kind: 'read',
                      jid: row.jid,
                      messageId: null,
                    },
                  },
                ]
              : []),
            ...row.said.flatMap(({ by }, index) =>
              by === 'agent'
                ? [
                    {
                      sequence: 1,
                      data: {
                        key: 'agente',
                        jid: row.sentTo ?? row.jid,
                        messageId: id(row, index),
                      },
                    },
                  ]
                : [],
            ),
          ]);
    return {};
  };
  const people = new People((_account, command) => call(command), '1');
  const listeners = new Set<() => void>();
  let unfolded = false;
  return {
    /** Shows the ones that are away. */
    unfold(open: boolean) {
      unfolded = open;
      for (const listener of listeners) listener();
    },
    model: new ListModel(
      call,
      people,
      () => +now,
      {
        until: ({ jids }: Pick<ChatRow, 'jids'>) => away.get(jids[0]!) ?? null,
        back: ({ jids }: Pick<ChatRow, 'jids'>) => back.get(jids[0]!) ?? null,
        open: (jids) => opened.push(...jids),
        oldest: () =>
          Math.min(
            ...rows
              .filter(({ jid }) => away.has(jid) || back.has(jid))
              .map(({ at }) => at ?? 0),
          ),
        unfolded: () => unfolded,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pending,
    ),
    state,
    opened,
  };
}

/** What stands on screen once everything it asks for came. */
async function shown(list: ListModel | AllChats) {
  for (let turn = 0; turn < 60; turn++) {
    list.look(0, 20);
    await settle();
  }
  return list.items.map((item) =>
    item.type === 'chat'
      ? `${item.account ?? ''}${item.chat.jid.split('@')[0]}`
      : 'text' in item
        ? `# ${item.text}`
        : item.type === 'away'
          ? `# Adiadas ${item.count}`
          : '',
  );
}

test('who waits for an answer stands after the pinned ones, the newest first', async () => {
  const { model } = account([
    { jid: 'pinned@lid', at: ago(1), said: [them], pinnedAt: 1 },
    { jid: 'answered@lid', at: ago(0), said: [me, them] },
    { jid: 'by-agent@lid', at: ago(0.01), said: [agent, them] },
    { jid: 'group@g.us', at: ago(0.02), said: [them] },
    { jid: '0@s.whatsapp.net', at: ago(0.03), said: [them] },
    { jid: 'today@s.whatsapp.net', at: ago(0.04), said: [them, me] },
    // The app does not know whether it is archived, so it stays.
    { jid: 'unsure@lid', at: ago(1), said: [them], archived: null },
    { jid: 'a-week@lid', at: ago(7), said: [them] },
    { jid: 'read@lid', at: ago(8), said: [them], unread: false },
    { jid: 'undated@lid', at: null, said: [them] },
  ]);
  model.show();
  assert.deepEqual(await shown(model), [
    '# Fixadas',
    'pinned',
    '# Esperando você',
    'today',
    'unsure',
    'a-week',
    '# Hoje',
    'answered',
    'by-agent',
    'group',
    '0',
    '# Mais antigas',
    'read',
    '# Sem data',
    'undated',
  ]);
  model.choose('unread');
  assert.ok(!(await shown(model)).includes('# Esperando você'));
});

test('a pin or a reaction answers nobody, and asks nothing; any message does', async () => {
  const { model, state } = account([
    { jid: '1@lid', at: ago(0.01), said: [pin, them, me] },
    { jid: '2@lid', at: ago(0.02), said: [pin, me, them] },
    { jid: '3@lid', at: ago(0.03), said: [reaction, me, them] },
    { jid: '4@lid', at: ago(0.04), said: [{ by: 'person', stub: 40 }, me] },
    { jid: '5@lid', at: ago(0.05), said: [{ ...them, type: 'audioMessage' }] },
    { jid: '6@lid', at: ago(0.06), said: [pin, { ...them, deleted: true }] },
  ]);
  model.show();
  assert.deepEqual(await shown(model), [
    '# Esperando você',
    '1',
    '5',
    '6',
    '# Hoje',
    '2',
    '3',
    '4',
  ]);
  // Those of a pin, once for this and once for what their row says; the others, only for it.
  assert.equal(state.reads, 9);
});

test('an unread chat waits however old, without reading the list down to it', async () => {
  const rows: Row[] = Array.from({ length: 350 }, (_, index) => ({
    jid: `${index}@g.us`,
    at: ago(index / 50),
    said: [them],
    unread: false,
  }));
  rows.push({ jid: 'old@lid', at: ago(400), said: [them] });
  const { model, state } = account(rows);
  model.show();
  model.look(0, 5);
  for (let turn = 0; turn < 60; turn++) await settle();
  assert.deepEqual(
    model.items.slice(0, 3).map(({ key }) => key),
    ['heading:Esperando você', 'chat:old@lid', 'heading:Hoje'],
  );
  assert.equal(state.pages, 1);
});

test('who was read no longer waits, here at once, and waits again when marked unread', async () => {
  const pending = new Pending();
  const rows: Row[] = [
    { jid: '1@lid', at: ago(0.1), said: [them] },
    { jid: '2@lid', at: ago(0.2), said: [them] },
    // The runtime does not know whether it was read, and its row has no mark either.
    { jid: '3@lid', at: ago(0.3), said: [them], unread: null },
  ];
  const { model } = account(rows, undefined, undefined, pending);
  const waiting = () =>
    model.items.flatMap((item) =>
      item.type === 'chat' && item.waiting ? [item.chat.jid] : [],
    );
  const mark = (unread: boolean) =>
    pending.ask({
      key: `${unread}`,
      kind: 'unread',
      value: unread,
      chat: model.rowOf('1@lid')!,
    });
  model.show();
  await shown(model);
  assert.deepEqual(waiting(), ['1@lid', '2@lid']);

  mark(false);
  assert.deepEqual(waiting(), ['2@lid']);
  mark(true);
  assert.deepEqual(waiting(), ['1@lid', '2@lid']);

  // On the phone, or by an agent.
  rows[1]!.unread = false;
  model.change();
  await shown(model);
  assert.deepEqual(waiting(), ['1@lid']);
  rows[1]!.unread = true;
  model.change();
  await shown(model);
  assert.deepEqual(waiting(), ['1@lid', '2@lid']);
});

const long = (count: number) => Array.from({ length: count }, () => them);

test('the filter of agents has the chats that one answered last, also after the person wrote again', async () => {
  const { model } = account([
    { jid: '1@lid', at: ago(0.01), said: [me, agent] },
    { jid: '2@lid', at: ago(0.02), said: [...long(150), agent, me] },
    { jid: '3@lid', at: ago(0.03), said: [them, me, agent] },
    { jid: '4@g.us', at: ago(1), said: [pin, agent] },
    { jid: '5@lid', at: ago(30), said: [agent, them], pinnedAt: 1 },
    { jid: '6@lid', at: ago(31), said: [them] },
  ]);
  model.show();
  model.choose('agent');
  assert.deepEqual(
    model.items.map((item) => 'text' in item && item.text),
    ['Carregando conversas…'],
  );
  assert.deepEqual(await shown(model), [
    '# Hoje',
    '2',
    '# Ontem',
    '4',
    '# Mais antigas',
    '5',
  ]);
});

test('what could not be found out is said, and tried again', async () => {
  const { model, state } = account([
    { jid: '1@lid', at: ago(0.01), said: [agent] },
    { jid: '2@lid', at: ago(0.02), said: [them, agent] },
    // Nobody reads that far back.
    { jid: '3@g.us', at: ago(0.03), said: [...long(500), agent] },
  ]);
  model.show();
  state.refuses = 'events';
  model.choose('agent');
  assert.deepEqual(await shown(model), []);
  assert.equal(model.problem, 'Não deu para saber o que os agentes enviaram.');
  state.refuses = 'messages';
  model.retry();
  const missing = '# Pode faltar conversa.';
  assert.deepEqual(await shown(model), ['# Hoje', '1', missing]);
  assert.equal(model.problem, null);
  state.refuses = '';
  model.retry();
  assert.deepEqual(await shown(model), ['# Hoje', '1', '2', missing]);
});

test('the list of all the accounts has one block of who waits, and says what is missing once', async () => {
  const [one, two] = [
    account([
      { jid: '1@lid', at: ago(0.03), said: [them] },
      { jid: '2@lid', at: ago(0.01), said: [me] },
    ]),
    account([
      { jid: '1@lid', at: ago(0.04), said: [them] },
      { jid: '2@lid', at: ago(0.02), said: [them] },
      { jid: '3@g.us', at: ago(0), said: [...long(500), agent] },
    ]),
  ];
  const list = new AllChats(
    new Map([
      ['a', one.model],
      ['b', two.model],
    ]),
  );
  list.show();
  assert.deepEqual(await shown(list), [
    '# Esperando você',
    'b2',
    'a1',
    'b1',
    '# Hoje',
    'b3',
    'a2',
  ]);
  list.choose('agent');
  assert.deepEqual(await shown(list), ['# Pode faltar conversa.']);
});

test('the heading counts who waits, and says when there can be more', async () => {
  const rows = Array.from({ length: 150 }, (_, index) => ({
    jid: `${index}@lid`,
    at: ago(index / 200),
    said: [index % 2 ? me : them],
  }));
  const { model, state } = account(rows);
  const count = () => {
    const [first] = model.items;
    return first?.type === 'heading' ? first.waiting : undefined;
  };
  model.show();
  state.holds = true;
  await shown(model);
  assert.deepEqual(count(), { count: 50, more: true });
  state.holds = false;
  model.change();
  await shown(model);
  assert.deepEqual(count(), { count: 75, more: false });
});

test('a chat that is away leaves the list, also from the pinned ones, and stands folded at the end', async () => {
  const rows: Row[] = [
    { jid: '1@lid', at: ago(0), said: [me] },
    { jid: '2@lid', at: ago(0.1), said: [them] },
    { jid: '3@lid', at: ago(1), said: [agent], pinnedAt: 1 },
    // Far below what the screen needs.
    ...Array.from({ length: 150 }, (_, index) => ({
      jid: `${100 + index}@g.us`,
      at: ago(20 + index),
      said: [them],
    })),
    { jid: '4@lid', at: ago(300), said: [them] },
  ];
  const away = new Map([
    ['2@lid', 30],
    ['3@lid', 10],
    ['4@lid', 20],
  ]);
  const { model, unfold } = account(rows, away);
  const other = account(
    [{ jid: '5@lid', at: ago(2), said: [them] }],
    new Map([['5@lid', 25]]),
  );
  model.show();
  const folded = await shown(model);
  assert.deepEqual(folded.slice(0, 3), ['# Hoje', '1', '# Mais antigas']);
  assert.equal(folded.at(-1), '# Adiadas 3');
  unfold(true);
  assert.deepEqual((await shown(model)).slice(-4), [
    '# Adiadas 3',
    '3',
    '4',
    '2',
  ]);
  for (const filter of ['unread', 'agent'] as const) {
    model.choose(filter);
    const listed = await shown(model);
    assert.ok(!listed.some((row) => ['2', '3', '4'].includes(row)), filter);
  }
  // It is still there to be found.
  model.search('sem nome');
  assert.ok((await shown(model)).includes('2'));
  model.search('');

  const list = new AllChats(
    new Map([
      ['a', model],
      ['b', other.model],
    ]),
  );
  list.show();
  list.choose('all');
  other.unfold(true);
  assert.deepEqual((await shown(list)).slice(-5), [
    '# Adiadas 4',
    'a3',
    'a4',
    'b5',
    'a2',
  ]);
  unfold(false);
  other.unfold(false);
  assert.equal((await shown(list)).at(-1), '# Adiadas 4');
  // The open one stays in sight, of its account alone.
  list.openChat('b', '5@lid');
  assert.deepEqual((await shown(list)).slice(-2), ['# Adiadas 4', 'b5']);
  list.openChat('a', '4@lid');
  assert.deepEqual((await shown(list)).slice(-2), ['# Adiadas 4', 'a4']);
  list.openChat('a', '1@lid');
  assert.equal((await shown(list)).at(-1), '# Adiadas 4');
});

test('one whose time came stands near the top, however old, and is said to be opened', async () => {
  const rows: Row[] = [
    { jid: '1@lid', at: ago(0), said: [them] },
    { jid: '2@lid', at: ago(0.1), said: [them] },
    { jid: '3@lid', at: ago(1), said: [me], pinnedAt: 1 },
    ...Array.from({ length: 150 }, (_, index) => ({
      jid: `${100 + index}@g.us`,
      at: ago(20 + index),
      said: [them],
    })),
    { jid: '4@g.us', at: ago(300), said: [me] },
  ];
  // The last one to come back first, and a pinned one in its own block.
  const back = new Map([
    ['4@g.us', 10],
    ['2@lid', 20],
    ['3@lid', 30],
  ]);
  const { model, opened } = account(rows, new Map(), back);
  model.show();
  const top = ['# Fixadas', '3', '# De volta', '2', '4'];
  assert.deepEqual((await shown(model)).slice(0, 7), [
    ...top,
    '# Esperando você',
    '1',
  ]);
  const count = model.items.find(({ key }) => key === 'heading:Esperando você');
  assert.deepEqual('waiting' in count! && count.waiting, {
    count: 1,
    more: false,
  });
  model.pick('chat:4@g.us');
  assert.deepEqual(opened, ['4@g.us']);

  const other = account(
    [{ jid: '5@lid', at: ago(2), said: [them] }],
    new Map(),
    new Map([['5@lid', 15]]),
  );
  const list = new AllChats(
    new Map([
      ['a', model],
      ['b', other.model],
    ]),
  );
  list.show();
  assert.deepEqual((await shown(list)).slice(0, 8), [
    '# Fixadas',
    'a3',
    '# De volta',
    'a2',
    'b5',
    'a4',
    '# Esperando você',
    'a1',
  ]);
});

test('a reaction moves the chat, but not since when the person waits', async () => {
  const rows: Row[] = [
    { jid: '1@lid', at: ago(3), movedAt: ago(0), said: [reaction, them] },
    {
      jid: '2@lid',
      at: ago(20),
      movedAt: ago(0.1),
      said: [reaction, them],
      unread: false,
    },
    { jid: '3@lid', at: ago(1), said: [them] },
  ];
  const { model } = account(rows);
  model.show();
  const expected = ['# Esperando você', '3', '1', '# Hoje', '2'];
  assert.deepEqual(await shown(model), expected);
  const list = new AllChats(new Map([['', model]]));
  list.show();
  assert.deepEqual(await shown(list), expected);
});

test('a chat of an agent is known by its number too, and not by a mark; a reply does not empty the list', async () => {
  const sentTo = '12025550101@s.whatsapp.net';
  const rows: Row[] = [
    { jid: '1@lid', at: ago(0.1), said: [agent], sentTo },
    { jid: '2@lid', at: ago(0.2), said: [them, agent] },
    { jid: '3@g.us', at: ago(0.3), said: long(500), marked: true },
  ];
  const { model, state } = account(rows);
  model.show();
  model.choose('agent');
  assert.deepEqual(await shown(model), ['# Hoje', '1', '2']);
  rows[0]!.said = [them, agent];
  rows[0]!.at = ago(0.05);
  state.refuses = 'messages';
  model.change();
  // Also while nobody can say more.
  assert.deepEqual((await shown(model)).slice(0, 3), ['# Hoje', '1', '2']);
  state.refuses = '';
  model.change();
  assert.deepEqual(await shown(model), ['# Hoje', '1', '2']);
});

test('with an account that cannot be read, the count of all of them says that there can be more', async () => {
  const one = account([{ jid: '1@lid', at: ago(0), said: [them] }]);
  const two = account([]);
  two.state.refuses = 'chats';
  const list = new AllChats(
    new Map([
      ['a', one.model],
      ['b', two.model],
    ]),
  );
  list.show();
  await shown(list);
  const [first] = list.items;
  assert.deepEqual(first?.type === 'heading' && first.waiting, {
    count: 1,
    more: true,
  });
});

test('the note of the agents tells whether it reads, or waits for the person to scroll', async () => {
  const rows = Array.from({ length: 250 }, (_, index) => ({
    jid: `${index}@lid`,
    at: ago(index / 500),
    said: [agent],
  }));
  const { model } = account(rows);
  model.show();
  model.choose('agent');
  assert.equal(model.items.at(-1)!.key, 'note:chats');
  await shown(model);
  assert.equal(model.items.at(-1)!.key, 'note:more');
});
