import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import { ListModel } from './model.ts';

type Row = {
  jid: string;
  at: number;
  listed?: boolean;
  own?: boolean;
  unread?: boolean;
  name?: string;
  deleted?: boolean;
  /** The last message was deleted only for the account, and this is the text of the one before. */
  before?: string;
  joined?: string[];
  /** The number that a message was sent to, while only that proves the chat. */
  through?: string;
  pinnedAt?: number;
};
const agent = 'agent-message';

/** A runtime with these chats, which writes down what it was asked. */
function setup(rows: Row[], clock?: () => number) {
  const asked: string[] = [];
  /** `old` is a runtime from before the pins: it ignores what it does not know. */
  const state = {
    rows,
    broken: false,
    old: false,
    /** What the page of all the chats waits for; the pinned ones do not. */
    held: Promise.resolve(),
    /** How many messages have a star. */
    starred: 0,
    /** The code their read fails with. */
    starsFail: null as string | null,
  };
  const call = async (command: ReadCommand): Promise<unknown> => {
    asked.push(
      command.command === 'chats'
        ? command.pinned
          ? 'pinned'
          : `${command.unread ? 'unread' : 'chats'} ${command.offset}`
        : command.command === 'messages' || command.command === 'contact'
          ? `${command.command} ${command.jid}`
          : command.command,
    );
    if (command.command === 'chats' && !command.pinned) await state.held;
    if (state.broken)
      throw Object.assign(new Error('Esta conta não está conectada.'), {
        code: 'NOT_CONNECTED',
      });
    if (command.command === 'chats')
      return state.rows
        .filter(
          (row) =>
            (command.unread !== true || row.unread) &&
            (!command.pinned || state.old || row.pinnedAt),
        )
        .toSorted((a, b) =>
          command.pinned && !state.old
            ? b.pinnedAt! - a.pinnedAt!
            : b.at - a.at,
        )
        .slice(command.offset, command.offset + command.limit)
        .map(
          ({
            jid,
            at,
            listed = true,
            own = false,
            unread,
            name,
            deleted,
            joined,
            through,
            pinnedAt,
          }) => ({
            jid,
            ...(pinnedAt && !state.old && { pinnedAt }),
            name: name ?? null,
            ...(joined && { joined: { jid, jids: joined } }),
            ...(through && { existence: { routeFrom: through } }),
            contact: through
              ? { mapping: 'known', phone: `+${through.split('@')[0]}` }
              : null,
            unread: unread ?? false,
            pending: {},
            activity: { timestamp: at },
            lastMessage: listed
              ? {
                  id: own ? agent : 'last',
                  fromMe: own,
                  contentType: deleted ? null : 'x',
                }
              : null,
          }),
        );
    if (command.command === 'messages') {
      const { own, before } =
        state.rows.find(({ jid }) => jid === command.jid) ?? {};
      const older = {
        id: 'before',
        jid: command.jid,
        fromMe: false,
        timestamp: 900,
        text: before,
        contentType: 'conversation',
      };
      return [
        {
          ...(before && { deletion: { source: 'messages.delete' } }),
          id: own ? agent : 'last',
          jid: command.jid,
          fromMe: !!own,
          participant: command.jid.endsWith('@g.us') ? '7@lid' : null,
          timestamp: 1000,
          status: own ? 4 : null,
          text: 'olá',
          contentType: 'conversation',
        },
        ...(before ? [older] : []),
      ];
    }
    if (command.command === 'contact')
      return {
        mapping: { status: 'unknown' },
        contacts: [
          { jid: command.jid, metadata: { name: { value: 'Fada Panqueca' } } },
        ],
      };
    if (command.command === 'events')
      return command.after
        ? []
        : [{ sequence: 4, data: { key: 'agente', messageId: agent } }];
    if (command.command === 'starred') {
      if (state.starsFail)
        throw Object.assign(new Error('Demorou.'), { code: state.starsFail });
      return Array.from({ length: state.starred }, (_, index) => ({
        id: `s${index}`,
        jid: index ? '3@lid' : 'g@g.us',
        fromMe: index === 1,
        participant: index ? null : '7@lid',
        timestamp: 1000 - index,
        text: `Guardada ${index}`,
      })).slice(command.offset, command.offset + command.limit);
    }
    return [
      { id: 'm', jid: '3@lid', fromMe: false, timestamp: 9, text: 'O farol' },
    ];
  };
  const people = new People((_account, command) => call(command), '1');
  const model = new ListModel(call, people, clock);
  const take = () => asked.splice(0);
  /** What the screen would do with room for this many rows. */
  const look = async (first: number, end: number) => {
    model.look(first, end);
    await rest();
  };
  return { model, state, take, look };
}
const rest = async () => {
  for (let turn = 0; turn < 60; turn++) await settle();
};
const many = (count: number, listed: (index: number) => boolean = () => true) =>
  Array.from({ length: count }, (_, index) => ({
    jid: `${index}@lid`,
    at: count - index,
    listed: listed(index),
  }));
const jids = (model: ListModel) =>
  model.items.flatMap((item) => (item.type === 'chat' ? [item.chat.jid] : []));
const chatReads = (asked: string[]) =>
  asked.filter((command) => command.startsWith('chats'));
const texts = (model: ListModel) =>
  model.items.flatMap((item) => ('text' in item ? [item.text] : []));

test('reads only what the screen needs, and nothing while hidden', async () => {
  const { model, take, look } = setup(many(1000));
  model.change();
  await rest();
  assert.deepEqual(take(), []);
  const hide = model.show();
  await rest();
  await look(0, 10);
  assert.deepEqual(chatReads(take()), ['chats 0']);
  await look(75, 85);
  assert.deepEqual(chatReads(take()), ['chats 100']);
  assert.equal(jids(model).length, 200);
  hide();
  model.change();
  await rest();
  assert.deepEqual(take(), []);
});

test('pinned chats stand first, the last one pinned at the top, also from far below', async () => {
  const { model, state, take, look } = setup(many(300));
  state.rows[250]!.pinnedAt = 1;
  state.rows[3]!.pinnedAt = 2;
  model.show();
  await rest();
  await look(0, 10);
  assert.deepEqual(chatReads(take()), ['chats 0']);
  assert.deepEqual(jids(model).slice(0, 6), [
    '3@lid',
    '250@lid',
    '0@lid',
    '1@lid',
    '2@lid',
    '4@lid',
  ]);
  // A new message changes nothing among them.
  state.rows[250]!.at = 9000;
  state.rows[2]!.at = 8000;
  model.change();
  await rest();
  assert.deepEqual(jids(model).slice(0, 4), [
    '3@lid',
    '250@lid',
    '2@lid',
    '0@lid',
  ]);
  delete state.rows[3]!.pinnedAt;
  model.change();
  await rest();
  assert.deepEqual(jids(model).slice(0, 5), [
    '250@lid',
    '2@lid',
    '0@lid',
    '1@lid',
    '3@lid',
  ]);
  // Only what the filter shows, and a search is not a list of pinned chats.
  state.rows[1]!.unread = true;
  state.rows[250]!.unread = true;
  model.choose('unread');
  await rest();
  assert.deepEqual(jids(model), ['250@lid', '1@lid']);
  state.rows[250]!.unread = false;
  model.change();
  await rest();
  assert.deepEqual(jids(model), ['1@lid']);
});

test('the pinned chats wait for the others, or for their failure', async () => {
  for (const fails of [false, true]) {
    const { model, state } = setup(many(3));
    state.rows[2]!.pinnedAt = 1;
    let answer = () => {};
    state.held = new Promise<void>((resolve, reject) => {
      answer = fails
        ? () =>
            reject(
              Object.assign(new Error('Esta conta não está conectada.'), {
                code: 'NOT_CONNECTED',
              }),
            )
        : resolve;
    });
    model.show();
    await rest();
    assert.deepEqual(texts(model), ['Carregando conversas…']);
    assert.deepEqual(jids(model), []);
    answer();
    await rest();
    assert.deepEqual(
      jids(model),
      fails ? ['2@lid'] : ['2@lid', '0@lid', '1@lid'],
    );
    assert.equal(!!model.problem, fails);
  }
});

test('a runtime from before the pins gives the list as it was', async () => {
  const { model, state } = setup(many(5));
  state.rows[4]!.pinnedAt = 1;
  state.old = true;
  model.show();
  await rest();
  assert.deepEqual(jids(model), ['0@lid', '1@lid', '2@lid', '3@lid', '4@lid']);
});

test('hidden rows are skipped until the screen is full', async () => {
  const { model, take, look } = setup(many(1000, (index) => index % 10 === 0));
  model.show();
  await rest();
  await look(0, 8);
  assert.deepEqual(chatReads(take()), ['chats 0', 'chats 100', 'chats 200']);
  assert.equal(jids(model).length, 30);
});

test('a change reads the first page and those on screen, and follows what moved', async () => {
  const { model, state, take, look } = setup(many(1000));
  model.show();
  await rest();
  for (const end of [90, 190, 290]) await look(end - 10, end);
  take();
  model.change();
  await rest();
  // The screen is on the third page: the second is not needed.
  assert.deepEqual(chatReads(take()), ['chats 0', 'chats 200']);
  // A chat from the third page goes to the top: every page down to it moves.
  state.rows[250]!.at = 5000;
  model.change();
  await rest();
  assert.deepEqual(chatReads(take()), ['chats 0', 'chats 100', 'chats 200']);
  const shown = jids(model);
  assert.equal(shown[0], '250@lid');
  assert.deepEqual(shown.slice(99, 102), ['98@lid', '99@lid', '100@lid']);
  assert.equal(new Set(shown).size, shown.length);
});

test('a failure is said once and tried again only when asked or changed', async () => {
  const { model, state, take, look } = setup(many(5));
  state.broken = true;
  model.show();
  await rest();
  await look(0, 0);
  assert.deepEqual(chatReads(take()), ['chats 0']);
  assert.match(model.problem!, /não está conectada/);
  state.broken = false;
  model.retry();
  await rest();
  assert.equal(model.problem, null);
  assert.equal(jids(model).length, 5);
});

test('previews are read for the rows on screen, and again only while they can change', async () => {
  const rows: Row[] = many(100);
  rows[0]!.own = true;
  rows[1]!.jid = '1@g.us';
  const { model, take, look } = setup(rows);
  model.show();
  await rest();
  await look(0, 4);
  assert.deepEqual(take().toSorted(), [
    'chats 0',
    'contact 7@lid',
    'events',
    'messages 0@lid',
    'messages 1@g.us',
    'messages 2@lid',
    'pinned',
    'status',
    'unread 0',
  ]);
  const line = (index: number) => {
    const item = model.items.filter(({ type }) => type === 'chat')[index]!;
    assert.ok(item.type === 'chat');
    return model.previewOf(item.chat);
  };
  assert.deepEqual([line(0).agent, line(0).status], [true, 4]);
  assert.deepEqual(
    line(1).text.map(({ text }) => text),
    ['Fada: ', 'olá'],
  );
  // Read messages from long ago no longer change.
  model.change();
  await rest();
  assert.deepEqual(take(), ['unread 0', 'chats 0', 'pinned']);
  // Unless they are deleted.
  rows[2]!.deleted = true;
  model.change();
  await rest();
  await look(0, 4);
  assert.ok(take().includes('messages 2@lid'));
  // The one that shows instead can go too, and the row does not say so.
  rows[2]!.before = 'antes';
  rows[2]!.at--;
  for (const said of ['antes', 'antes de antes']) {
    rows[2]!.before = said;
    model.change();
    await rest();
    await look(0, 4);
    assert.equal(line(2).text[0]!.text, said);
  }
});

test('filters and search have their own place, and leaving the search returns to it', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rows: Row[] = many(150);
  rows[3]!.name = 'Capitão Farol';
  rows[4]!.unread = true;
  const { model, take, look } = setup(rows);
  model.show();
  await rest();
  await look(0, 10);
  model.scrolled(300);
  take();
  model.search('F');
  await rest();
  // The last one was asked for before the second said that it ends the list.
  assert.deepEqual(chatReads(take()), ['chats 0', 'chats 100', 'chats 200']);
  assert.ok(texts(model).includes('Digite ao menos 2 letras.'));
  model.search('Farol ');
  assert.deepEqual(jids(model), ['3@lid']);
  t.mock.timers.tick(249);
  assert.equal(take().includes('search'), false);
  t.mock.timers.tick(1);
  await rest();
  assert.deepEqual(
    take().filter((command) => command === 'search'),
    ['search'],
  );
  const found = model.items.find(({ type }) => type === 'found')!;
  model.pick(found.key);
  assert.deepEqual(model.opened, {
    jid: '3@lid',
    jids: ['3@lid'],
    title: 'Capitão Farol',
    messageId: 'm',
    turn: 1,
  });
  model.pick(found.key);
  assert.equal(model.opened!.turn, 2);
  model.search('');
  assert.equal(model.scroll, 300);
  assert.equal(jids(model).length, 100);
  model.choose('unread');
  await rest();
  assert.deepEqual(jids(model), ['4@lid']);
  assert.equal(model.scroll, 0);
});

test('the arrows start at the open chat and skip headings', async () => {
  const rows: Row[] = many(5);
  rows[4]!.name = 'Capitão Farol';
  const { model } = setup(rows);
  model.show();
  await rest();
  assert.deepEqual(texts(model), ['Mais antigas']);
  assert.equal(model.move(1), 1);
  model.pick('chat:2@lid');
  assert.equal(model.move(1), 4);
  assert.equal(model.move(Infinity), 5);
  assert.equal(model.move(-Infinity), 1);
  model.search('capitão');
  await rest();
  assert.equal(model.move(1), 1);
  assert.equal(model.move(1), 1);
  // The open chat is only one of the results.
  model.search('contato');
  await rest();
  assert.equal(model.active, -1);
});

test('an open chat stays the same one when the runtime joins it under its other address', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rows: Row[] = many(150);
  rows[120]!.jid = '12025550101@s.whatsapp.net';
  const { model, state, look } = setup(rows);
  model.show();
  await rest();
  await look(110, 125);
  model.pick('chat:12025550101@s.whatsapp.net');
  const { opened } = model;
  // It moves up as the LID, while the page it was in may still hold the number.
  const jids = ['3@lid', '12025550101@s.whatsapp.net'];
  state.rows = rows.filter((_, index) => index !== 120);
  state.rows[3] = {
    ...rows[3]!,
    name: 'Dona Marmota',
    joined: jids,
  };
  model.change();
  await rest();
  assert.equal(model.active, 4);
  assert.equal(
    model.items.filter(
      (item) => item.type === 'chat' && jids.includes(item.chat.jid),
    ).length,
    1,
  );
  model.pick('chat:3@lid');
  assert.equal(model.opened, opened);
  // A found message keeps the address it is stored under.
  model.search('ol');
  await rest();
  assert.equal(model.chatOf(jids[1]!).title, 'Dona Marmota');
});

test('a chat started here is the same one in the list, before and after the answer comes under the LID', async () => {
  const number = '12025550101@s.whatsapp.net';
  const rows: Row[] = [{ jid: '1@g.us', at: 100 }];
  const { model, state } = setup(rows);
  model.show();
  await rest();
  // Nothing was sent: the list knows nothing of it.
  model.openChat(number, null, 'Dona Marmota');
  assert.deepEqual([model.active, model.rowOf(number)], [-1, undefined]);
  // It goes by the number, which alone takes a message.
  state.rows = [{ jid: '9@lid', at: 200, own: true, through: number }, ...rows];
  model.change();
  await rest();
  assert.equal(model.rowOf(number)?.jid, number);
  assert.equal(model.active, 1);
  model.openChat('1@g.us');
  // Also from a message that is found under the LID.
  model.openChat('9@lid', 'last');
  assert.equal(model.opened?.jid, number);
  const { turn } = model.opened!;

  model.settle(['9@lid', number]);
  state.rows = [{ jid: '9@lid', at: 300, unread: true }, ...rows];
  model.change();
  await rest();
  assert.equal(model.rowOf(number)?.jid, '9@lid');
  assert.equal(model.active, 1);
  assert.deepEqual([model.opened?.jid, model.opened?.turn], [number, turn]);
  // The addresses of another chat change nothing.
  model.settle(['8@lid']);
  assert.deepEqual(model.opened?.jids, ['9@lid', number]);
});

test('at midnight the chats go under the headings of the new day', async () => {
  let now = new Date(2026, 11, 28, 23, 50);
  const at = now.getTime() / 1000 - 60;
  const { model } = setup([{ jid: '1@g.us', at }], () => now.getTime());
  model.show();
  await rest();
  assert.deepEqual(texts(model), ['Hoje']);
  now = new Date(2026, 11, 29, 0, 10);
  model.refreshDay();
  assert.deepEqual(texts(model), ['Ontem']);
  assert.deepEqual(jids(model), ['1@g.us']);
});

test('an old chat that comes to the end of exactly one full page shows', async () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    jid: `${1000 + index}@lid`,
    at: 1000 - index,
  }));
  const { model, state } = setup(rows);
  model.show();
  await settle();
  model.look(85, 100);
  await settle();
  state.rows = [...rows, { jid: '5000@lid', at: 1 }];
  model.change();
  await settle();
  assert.equal(jids(model).length, 101);
});

const found = (model: ListModel) =>
  model.items.flatMap((item) => (item.type === 'found' ? [item.found] : []));

test('a chat found among the unread ones is still found once it is read', async () => {
  const { model, state, look } = setup(many(300));
  const [far, jid] = [state.rows[250]!, '250@lid'];
  far.unread = true;
  model.show();
  await look(0, 10);
  model.seek(jid, { unread: true });
  await rest();
  assert.equal(model.rowOf(jid)?.unread, true);
  far.unread = false;
  model.change();
  await rest();
  assert.equal(model.rowOf(jid), undefined);
  model.seek(jid);
  await rest();
  assert.equal(model.rowOf(jid)?.unread, false);
});

test('the starred messages take the place of the chats, and open their own', async () => {
  const { model, state, take, look } = setup(many(5));
  state.rows[3]!.name = 'Capitão Farol';
  state.starred = 120;
  const hide = model.show();
  await rest();
  model.scrolled(300);
  model.showStarred();
  assert.deepEqual(texts(model), ['Carregando mensagens…']);
  await rest();
  await look(0, 10);
  assert.deepEqual([found(model).length, model.scroll], [100, 0]);
  assert.deepEqual(
    found(model)
      .slice(0, 3)
      .map((one) => model.authorOf(one)),
    ['Fada: ', 'Você: ', ''],
  );
  await look(90, 100);
  assert.deepEqual([found(model).length, texts(model)], [120, []]);
  model.pick(model.items[1]!.key);
  assert.deepEqual(
    [model.opened?.jid, model.opened?.title, model.opened?.messageId],
    ['3@lid', 'Capitão Farol', 's1'],
  );

  // A search or a filter leaves them, an empty search to the same place in the list.
  model.search('');
  assert.deepEqual([model.starred, model.scroll], [false, 300]);
  assert.equal(jids(model).length, 5);
  model.showStarred();
  model.choose('all');
  assert.deepEqual([model.starred, model.scroll], [false, 0]);
  model.showStarred();
  hide();
  take();
  model.change();
  await rest();
  assert.deepEqual([model.starred, take()], [false, []]);
});

test('a change reads the starred messages again, and nobody loses their place', async () => {
  const { model, state, look } = setup(many(5));
  state.starred = 250;
  model.show();
  model.showStarred();
  await rest();
  await look(90, 100);
  await look(190, 200);
  await look(0, 250);
  assert.equal(found(model).length, 250);
  model.pick(model.items[240]!.key);
  // What is on screen meanwhile is what was there, without a word about it.
  const seen = new Set<string>();
  model.subscribe(() => seen.add(`${model.items.length} ${model.active}`));
  model.change();
  model.change();
  await rest();
  assert.deepEqual([...seen], ['250 240']);

  state.starred = 0;
  model.change();
  await rest();
  assert.deepEqual(texts(model), ['Nenhuma favorita']);
});

test('a full last page is no unfinished list, and changes do not hold the next page', async () => {
  const { model, state, look } = setup(many(5));
  state.starred = 100;
  model.show();
  model.showStarred();
  await rest();
  await look(90, 100);
  assert.deepEqual(texts(model), []);
  const seen = new Set<string>();
  model.subscribe(() => seen.add(texts(model).join()));
  model.change();
  await rest();
  assert.deepEqual([...seen], ['']);

  state.starred = 350;
  model.change();
  await rest();
  assert.equal(found(model).length, 350);

  const other = setup(many(5));
  other.state.starred = 350;
  other.model.show();
  other.model.showStarred();
  await rest();
  // At the end, with one more change behind each read.
  other.model.change();
  other.model.look(90, 100);
  other.model.change();
  await rest();
  assert.equal(found(other.model).length, 200);
});

test('a read of the starred messages that fails is not the last word', async () => {
  const { model, state, take } = setup(many(5));
  state.starred = 2;
  model.show();
  model.showStarred();
  await rest();
  // They stay, and the problem says that they can be old.
  state.starsFail = 'TIMEOUT';
  model.change();
  await rest();
  assert.match(model.problem!, /mensagens favoritas. Demorou/);
  assert.equal(found(model).length, 2);
  state.starsFail = null;
  state.starred = 1;
  model.retry();
  await rest();
  assert.deepEqual([found(model).length, model.problem], [1, null]);

  // One more change while the read that fails is on its way.
  state.starsFail = 'TIMEOUT';
  model.change();
  state.starsFail = null;
  state.starred = 3;
  model.change();
  await rest();
  assert.deepEqual([found(model).length, model.problem], [3, null]);

  // A runtime without the command hears it again only from the person.
  state.starsFail = 'INVALID_ARGUMENT';
  model.change();
  await rest();
  assert.match(model.problem!, /Esta conta precisa ser atualizada/);
  take();
  model.change();
  await rest();
  assert.ok(!take().includes('starred'));
  assert.match(model.problem!, /Esta conta precisa ser atualizada/);
  state.starsFail = null;
  model.retry();
  await rest();
  assert.equal(model.problem, null);
});
