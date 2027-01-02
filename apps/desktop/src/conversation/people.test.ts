import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Call, ReadCommand } from '../bridge.ts';
import { readPage } from '../list/rows.ts';
import type { Item } from './message.ts';
import { Everyone, People, peopleOf, reactorsOf, tickOf } from './people.ts';

const pn = '12025550101@s.whatsapp.net';
const lid = '900000001@lid';
type Event = { sequence: number; data: Record<string, unknown> };

function setup(events: Event[] = []) {
  const asked: ReadCommand[] = [];
  const contacts = new Map<string, unknown>();
  const state = { events, asked, contacts, fail: false };
  const call: Call = async (_account, command) => {
    asked.push(command);
    await Promise.resolve();
    if (state.fail) throw new Error('fail');
    switch (command.command) {
      case 'status':
        return {
          accountJid: '12025550100:3@s.whatsapp.net',
          accountLid: '900000000:3@lid',
        };
      case 'contact':
        return contacts.get(command.jid);
      case 'events': {
        const rows = state.events.filter(
          ({ sequence }) => sequence > command.after,
        );
        return command.tail ? rows.slice(-command.tail) : rows.slice(0, 100);
      }
      default:
        throw new Error(command.command);
    }
  };
  return { state, people: new People(call, '12025550100') };
}

const contact = (
  metadata: Record<string, string>,
  { jid = pn, phone = '+12025550101' as string | null, status = 'known' } = {},
) => ({
  phone,
  mapping: { status },
  contacts: [
    {
      jid,
      metadata: Object.fromEntries(
        Object.entries(metadata).map(([field, value]) => [field, { value }]),
      ),
    },
  ],
});
const settle = async () => {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
};

test('the number of a LID is only one that the runtime is sure of', async () => {
  const { state, people } = setup();
  const numberWith = async (status: string, phone: string | null) => {
    state.contacts.set(lid, contact({}, { jid: lid, status, phone }));
    people.reread(lid);
    await settle();
    return people.number(lid);
  };
  assert.equal(await numberWith('known', '+12025550101'), pn);
  assert.equal(await numberWith('conflict', null), null);
  // A row of the list says the same, and goes by the number only while that is sure.
  const row = (mapping: string, more: object) =>
    readPage([
      {
        jid: lid,
        contact: {
          mapping,
          phone: mapping === 'known' ? '+12025550101' : null,
        },
        lastMessage: { id: 'm' },
        ...more,
      },
    ]).rows[0]!;
  const existence = { routeFrom: pn };
  assert.deepEqual(row('known', { existence }).jids, [pn, lid]);
  assert.deepEqual(row('known', {}).jids, [lid, pn]);
  assert.deepEqual(row('conflict', { existence }).jids, [lid]);
});

const sent = (sequence: number, sender = 'agente'): Event => ({
  sequence,
  data: { key: `${sender}-${sequence}`, messageId: `m${sequence}` },
});

test('names come from the runtime, never from a LID', async () => {
  const { state, people } = setup();
  assert.equal(people.name(pn), '+1 202 555-0101');
  assert.equal(people.name(lid), 'Carregando o nome…');
  state.contacts.set(pn, contact({ name: 'Pipa\nAzul', notify: 'pi' }));
  state.contacts.set(
    lid,
    contact({ notify: 'pipa' }, { jid: lid, phone: null, status: 'unknown' }),
  );
  people.want([pn, lid, '1@g.us', pn]);
  await settle();
  assert.equal(people.name(pn), 'Pipa Azul');
  assert.equal(people.phone(pn), '+1 202 555-0101');
  assert.equal(people.name(lid), '~pipa');
  assert.equal(people.name(lid, 'Título'), 'Título');
  people.want([pn, lid]);
  assert.equal(state.asked.length, 2);
});

test('a conflict uses only labels of that exact identity', async () => {
  const { state, people } = setup();
  state.contacts.set(
    lid,
    contact({ name: 'Outra' }, { jid: pn, phone: null, status: 'conflict' }),
  );
  people.want([lid]);
  await settle();
  assert.equal(people.name(lid), 'Contato sem nome');
  assert.equal(people.conflict(lid), true);
});

test('its own identifiers, on any device', async () => {
  const { people } = setup();
  await people.update();
  assert.ok(people.isSelf('12025550100@s.whatsapp.net'));
  assert.ok(people.isSelf('900000000:9@lid'));
  // The same digits as a LID and as a number are not the same person.
  assert.ok(!people.isSelf('12025550100@lid'));
});

test('agents are told from the owner, also far back, and only then it is known', async () => {
  const events = Array.from({ length: 350 }, (_, index) =>
    sent(
      index * 3 + 1,
      ['whatscli-tui', 'agente', 'whatscli-desktop', 'agente'][index % 4]!,
    ),
  );
  const { state, people } = setup(events);
  assert.equal(people.agentsKnown, false);
  state.fail = true;
  await people.update();
  assert.equal(people.agentsKnown, false);
  state.fail = false;
  await people.update();
  assert.equal(people.agentsKnown, true);
  assert.ok(people.journal.isAgent('m4'));
  assert.ok(people.journal.isAgent('m1048'));
  // Of the retired terminal interface, still in the journals of accounts in use.
  assert.ok(!people.journal.isAgent('m1'));
  // Of this app.
  assert.ok(!people.journal.isAgent('m7'));
  assert.ok(!people.journal.isAgent('outra'));
});

test('later it reads only what is new, or everything of another journal', async () => {
  const { state, people } = setup([sent(5)]);
  await people.update();
  state.asked.length = 0;
  for (let sequence = 6; sequence < 260; sequence++)
    state.events.push(sent(sequence));
  await people.update();
  assert.ok(people.journal.isAgent('m259'));
  assert.ok(state.asked.length <= 4);
  state.events = [sent(259, 'outro'), sent(300)];
  await people.update();
  assert.ok(people.journal.isAgent('m300'));
  assert.ok(!people.journal.isAgent('m100'));
});

test('a person has the same name in the list and in the conversation', async () => {
  const cases: [string, Record<string, string>, string | null, string][] = [
    [pn, { name: ' Pipa ', verifiedName: 'Loja', notify: 'pi' }, null, 'known'],
    [pn, { verifiedName: 'Loja\nAzul', notify: 'pi' }, null, 'known'],
    [pn, { notify: 'pi' }, null, 'unknown'],
    [pn, {}, null, 'unknown'],
    [pn, { notify: 'pi' }, null, 'conflict'],
    [lid, { name: 'Pipa' }, '+12025550101', 'known'],
    [lid, {}, '+12025550101', 'known'],
    [lid, {}, null, 'unknown'],
    ['1@g.us', {}, null, 'unknown'],
  ];
  for (const title of [null, 'Título'])
    for (const [jid, metadata, phone, status] of cases) {
      const { state, people } = setup();
      state.contacts.set(
        jid,
        contact(metadata, { jid: pn, phone: phone ?? null, status }),
      );
      people.want([jid]);
      await settle();
      const { rows } = readPage([
        {
          jid,
          name: title,
          lastMessage: { id: 'a' },
          contact: {
            phone,
            mapping: status,
            labels: Object.entries(metadata).map(([field, value]) => ({
              field,
              value,
              jid: pn,
            })),
          },
        },
      ]);
      assert.equal(people.name(jid, title), rows[0]!.title);
    }
});

test('the list and the conversation read an account journal once for each change', async () => {
  const { state } = setup([sent(5)]);
  const calls: string[] = [];
  const everyone = new Everyone(async (_account, { command }) => {
    calls.push(command);
    return command === 'events' ? state.events : {};
  });
  const people = everyone.of('1');
  assert.equal(everyone.of('1'), people);
  assert.notEqual(everyone.of('2'), people);
  everyone.receive({ type: 'changed', account: '1' });
  await settle();
  assert.deepEqual(calls, []);
  people.start();
  people.start();
  await settle();
  assert.deepEqual(calls, ['status', 'events']);
  calls.length = 0;
  everyone.receive({ type: 'changed', account: '1' });
  people.start();
  await settle();
  assert.deepEqual(
    calls.filter((command) => command === 'events'),
    ['events'],
  );
});

test('who a text mentions has a name, a telephone or no name, but never the number of a LID', async () => {
  const { state, people } = setup();
  const [named, numbered] = ['900000002@lid', '900000003@lid'];
  state.contacts.set(named, contact({ name: 'Balão' }, { jid: named }));
  state.contacts.set(numbered, contact({}, { jid: numbered }));
  people.start();
  assert.equal(people.mentioned(named), 'Contato sem nome');
  people.want([named, numbered]);
  await settle();
  assert.deepEqual(
    [named, numbered, lid, pn, '900000000@lid'].map(people.mentioned),
    ['Balão', '+1 202 555-0101', 'Contato sem nome', '+1 202 555-0101', 'Você'],
  );
});

test('who is mentioned from here keeps the name that the group gave, until the contact has one', async () => {
  const { people, state } = setup();
  people.introduce(lid, '~Pipa');
  await settle();
  // The contact alone does not know who the LID is.
  assert.equal(people.mentioned(lid), '~Pipa');
  const other = { jid: lid, phone: null, status: 'conflict' };
  state.contacts.set(lid, contact({}, other));
  people.reread(lid);
  await settle();
  assert.equal(people.mentioned(lid), 'Contato sem nome');
  const found = contact({ notify: 'Pipa Vermelha' }, { jid: lid });
  state.contacts.set(lid, found);
  people.reread(lid);
  await settle();
  assert.equal(people.mentioned(lid), '~Pipa Vermelha');
});

test('the ticks hide a read only in a direct chat of an account without read receipts', () => {
  const [person, lid] = ['12025550101@s.whatsapp.net', '90001@lid'];
  for (const [status, jid, readReceipts, shown] of [
    [4, person, false, 3],
    [5, lid, false, 3],
    [4, '1@g.us', false, 4],
    [4, person, true, 4],
    [4, person, null, 4],
    [2, person, false, 2],
    [0, person, false, 0],
    [null, person, false, null],
  ] as const)
    assert.equal(tickOf(status, jid, readReceipts), shown);
});

test('the account comes first, and nobody is named when the runtime does not know', () => {
  const [jid, self] = ['1@lid', '2@lid'];
  const reactions = [
    { emoji: '👀', fromMe: null, sender: null },
    { emoji: '🎉', fromMe: false, sender: null },
    { emoji: '👍', fromMe: null, sender: self },
  ];
  const who = (jid: string) =>
    reactorsOf({ jid, reactions }, (jid) => jid === self);
  assert.deepEqual(who(jid), [
    { emoji: '👍', own: true, sender: self },
    { emoji: '👀', own: false, sender: null },
    { emoji: '🎉', own: false, sender: jid },
  ]);
  assert.equal(who('3@g.us')[2]!.sender, null);
});

test('the names of the newest messages of a group are read first, two at a time, each once', async () => {
  const person = (index: number) => `90000000${index}@lid`;
  const written = (index: number, more = {}) =>
    ({
      message: { participant: person(index), fromMe: false, ...more },
    }) as unknown as Item;
  const group = '120363000000000001@g.us';
  const asked: string[] = [];
  const answers: (() => void)[] = [];
  const people = new People((_account, command) => {
    asked.push((command as { jid: string }).jid);
    return new Promise((done) => answers.push(() => done(contact({}))));
  }, '12025550100');
  // Oldest first, as the rows are on screen.
  people.want(
    peopleOf(group, [
      written(1),
      written(2, {
        mentions: [person(7)],
        quote: { participant: person(6), mentions: [person(8)] },
        contacts: [{ name: null, phones: ['+1 202 555 0101', '555-0195'] }],
      }),
      written(9, { fromMe: true }),
      { pin: { participant: person(3), fromMe: false } } as unknown as Item,
      written(4),
      written(5),
      written(4),
    ]),
  );
  assert.deepEqual(asked, [4, 5].map(person));
  while (answers.length) {
    assert.ok(answers.length <= 2);
    answers.shift()!();
    await settle();
  }
  assert.deepEqual(asked, [
    ...[4, 5, 3, 2, 6, 7, 8].map(person),
    pn,
    person(1),
  ]);
});

test('the name that the account saved is told from the one a person chose', async () => {
  const { people, state } = setup();
  const other = '12025550102@s.whatsapp.net';
  state.contacts.set(pn, contact({ name: 'Pipa', notify: 'pi' }));
  state.contacts.set(other, contact({ notify: 'bia' }, { jid: other }));
  assert.equal(people.saved(pn), null);
  people.want([pn, other]);
  await settle();
  assert.deepEqual(
    [pn, other].map((jid) => people.saved(jid)),
    ['Pipa', null],
  );
});

test('once a number is saved, everyone known to have it is read again, at once', async () => {
  const other = '12025550102@s.whatsapp.net';
  const names: Record<string, string> = {
    [lid]: 'Bia',
    [pn]: 'Bia',
    [other]: 'Rui',
  };
  const asked: string[] = [];
  const people = new People((_account, command) => {
    const { jid } = command as { jid: string };
    asked.push(jid);
    return Promise.resolve({
      phone: jid === other ? '+12025550102' : `+${pn.split('@')[0]!}`,
      mapping: { status: 'known' },
      contacts: [{ jid, metadata: { name: { value: names[jid] } } }],
    });
  }, '12025550100');
  people.want([lid, pn, other]);
  await settle();
  names[lid] = names[pn] = 'Bia Lima';
  asked.length = 0;
  const moment = Date.now() - 1;
  people.renamed(pn, []);
  await settle();
  assert.deepEqual(asked.toSorted(), [lid, pn].toSorted());
  assert.equal(people.saved(lid), 'Bia Lima');
  assert.equal(people.savedSince(lid, moment), 'Bia Lima');
  assert.equal(people.savedSince(lid, Date.now() + 1), null);
});

test('a LID read before its number was known is read again once the person is saved', async () => {
  const { state, people } = setup();
  const named = (name: string) => ({
    phone: null,
    mapping: { status: 'unknown' },
    contacts: [{ jid: lid, metadata: { name: { value: name } } }],
  });
  state.contacts.set(lid, named('Bia'));
  people.want([lid]);
  await settle();
  state.contacts.set(lid, named('Bia Lima'));
  people.renamed(pn, [lid, pn]);
  await settle();
  assert.equal(people.saved(lid), 'Bia Lima');
});

test('a name is as new as its answer, and not as the question that is on its way', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { state, people } = setup();
  state.contacts.set(pn, {
    phone: null,
    contacts: [{ jid: pn, metadata: { name: { value: 'Bia' } } }],
  });
  people.want([pn]);
  await settle();
  assert.equal(people.savedSince(pn, 999_999), 'Bia');
  t.mock.timers.setTime(1_002_000);
  people.reread(pn);
  assert.equal(people.savedSince(pn, 1_001_000), null);
  await settle();
  assert.equal(people.savedSince(pn, 1_001_000), 'Bia');
});
