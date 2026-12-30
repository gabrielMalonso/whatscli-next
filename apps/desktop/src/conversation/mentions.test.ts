import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { everyone } from '../list/text.ts';
import type { Group, Member } from '../panel/group.ts';
import {
  afterChange,
  asAsked,
  asEdited,
  asWritten,
  endingAt,
  findPeople,
  joined,
  mentionable,
  offered,
  parts,
  trimmed,
  typedAt,
  wholeGroup,
  withMention,
} from './mentions.ts';
import type { Words } from './mentions.ts';

const ana = '12025550101@s.whatsapp.net';
const other = '900000000000002@lid';

/** `[Ana]` in the text is a mention, of the first person, then of the second. */
function words(marked: string, people = [ana, other]): Words {
  let text = '';
  const mentions = [];
  for (const part of marked.split(/(\[[^\]]+\])/)) {
    const name = /^\[(.+)\]$/.exec(part)?.[1];
    if (name)
      mentions.push({
        at: text.length,
        said: `@${name}`,
        jid: people[mentions.length]!,
      });
    text += name ? `@${name}` : part;
  }
  return { text, mentions };
}
const left = (before: Words, after: string, caret: number | null) =>
  afterChange(before, after, caret).map(({ at, jid }) => [at, jid]);

test('a mention goes with its name, and a change in the name ends it', () => {
  const said = words('Oi, [Ana], vem?');
  assert.deepEqual(left(said, 'Oi oi, @Ana, vem?', 5), [[7, ana]]);
  assert.deepEqual(left(said, 'Oi, @Ana, vem já?', 16), [[4, ana]]);
  assert.deepEqual(left(said, 'Oi, @Aana, vem?', 7), []);
  // Another name from then on.
  assert.deepEqual(left(said, 'Oi, @Anas, vem?', 9), []);
  assert.deepEqual(left(said, 'Oi, @Ana5, vem?', 9), []);
  assert.deepEqual(left(said, 'Oi, @Ana!, vem?', 9), [[4, ana]]);
  assert.deepEqual(left(said, '', 0), []);
});

test('of two people with one name, the one that was taken out is no longer mentioned', () => {
  const both = words('[Ana] [Ana]');
  assert.deepEqual(left(both, '@Ana', 0), [[0, other]]);
  assert.deepEqual(left(both, '@Ana', 4), [[0, ana]]);
  // Nothing tells which one it was, as in an undo.
  assert.deepEqual(left(both, '@Ana', null), []);
});

test('no change gives a name to another person', async () => {
  const letters = fc.constantFrom('@Ana', '@Ana', '@Ana', ' ', 'x', ' @Ana ');
  const change = fc.record({
    from: fc.nat(40),
    length: fc.nat(6),
    put: fc.constantFrom('', '', ' ', 'x', '@Ana', '@Ana '),
    known: fc.boolean(),
  });
  await fc.assert(
    fc.property(
      fc.array(letters, { maxLength: 8 }),
      fc.array(change, { maxLength: 6 }),
      (pieces, changes) => {
        // Each letter is itself wherever it goes, and so is each mention, by its first letter.
        let id = 0;
        let now: { letter: string; id: number }[] = [];
        let said: Words = { text: '', mentions: [] };
        const homes = new Map<string, number>();
        const put = (text: string) =>
          Array.from(text, (letter) => ({ letter, id: id++ }));
        for (const piece of pieces) {
          const at = now.length;
          now = [...now, ...put(piece)];
          said = { ...said, text: said.text + piece };
          if (piece !== '@Ana') continue;
          homes.set(`${at}@lid`, now[at]!.id);
          said = {
            ...said,
            mentions: [...said.mentions, { at, said: piece, jid: `${at}@lid` }],
          };
        }
        for (const { from, length, put: added, known } of changes) {
          const at = Math.min(from, now.length);
          now = [...now.slice(0, at), ...put(added), ...now.slice(at + length)];
          const text = now.map(({ letter }) => letter).join('');
          const caret = known ? at + added.length : null;
          said = { text, mentions: afterChange(said, text, caret) };
          for (const mention of said.mentions) {
            const there = now[mention.at]!.id;
            // The same name typed again in its place is still the one it was.
            for (const [jid, first] of homes)
              if (there === first) assert.equal(mention.jid, jid);
          }
        }
      },
    ),
    { numRuns: 3000 },
  );
});

test('what leaves has the digits of each one, and what comes back has the names', () => {
  const said = trimmed(
    words('  [Ana Maria]: fale com [~Nina]. [Ana Maria]\n', [ana, other, ana]),
  );
  assert.deepEqual(asAsked(said), {
    text: '@12025550101: fale com @900000000000002. @12025550101',
    mentions: [ana, other],
  });
  assert.equal(asAsked(words('Oi')), 'Oi');
  const both = joined(words('Oi, [Ana]'), words('E [Rui]', [other]));
  assert.deepEqual(both, words('Oi, [Ana]\nE [Rui]'));
  assert.deepEqual(
    parts(both).filter(({ mention }) => mention),
    ['@Ana', '@Rui'].map((text) => ({ text, mention: true })),
  );
  assert.deepEqual(endingAt(both.mentions, 8), [4, 8]);
  assert.equal(endingAt(both.mentions, 7), null);
  // The box did not take the name.
  const lost = withMention(words('Oi'), { at: 0, said: '@Ana', jid: ana });
  assert.deepEqual(lost, words('Oi'));
});

test('a stored text is edited with its names, and only someone new is told to the runtime', () => {
  const lid = (user: string) => `${user}@lid`;
  const names = new Map([
    [lid('11'), 'Ana'],
    [lid('22'), 'Ana'],
    [lid('33'), 'Ana Maria'],
  ]);
  const name = (jid: string) => names.get(jid)!;
  const stored = '@11, @22 e @33: veja @99, @11x';
  const jids = [...names.keys()];
  const said = asWritten(stored, jids, name);
  assert.equal(said.text, '@Ana, @Ana e @Ana Maria: veja @99, @11x');
  assert.equal(asEdited(said, jids), stored);
  // The second of two people with one name is taken out.
  const text = '@Ana e @Ana Maria: veja @99, @11x';
  const left = { text, mentions: afterChange(said, text, 5) };
  assert.equal(asEdited(left, jids), '@11 e @33: veja @99, @11x');
  // With someone new, everyone that the text still has is named, also in bare digits.
  const more = withMention(
    { ...left, text: `${text} @Rui` },
    { at: text.length + 1, said: '@Rui', jid: lid('44') },
  );
  assert.deepEqual(asEdited(more, jids), {
    text: '@11 e @33: veja @99, @11x @44',
    mentions: [lid('11'), lid('33'), lid('44')],
  });
  // The same digits for two people name nobody.
  const both = ['55@lid', '55@s.whatsapp.net'];
  assert.deepEqual(asWritten('@55', both, () => 'Eva').mentions, []);
});

test('an @ asks for people where a name can begin, until a space', () => {
  const at = (text: string, caret = text.length) =>
    typedAt({ text, mentions: [] }, caret)?.query;
  assert.equal(at('@'), '');
  assert.equal(at('Oi (@jo'), 'jo');
  assert.equal(at('Oi\n@João'), 'João');
  assert.equal(at('ana@exemplo'), undefined);
  assert.equal(at('@Ana Ma'), undefined);
  assert.equal(at('@an)'), undefined);
  assert.equal(at('@Ana', 2), undefined);
  assert.equal(at('@ depois', 1), '');
  const chosen = words('[Ana] e @r');
  assert.equal(typedAt(chosen, 4), null);
  assert.deepEqual(typedAt(chosen, 9), { from: 7, query: 'r' });
});

const member = (jid: string, name: string | null, change = {}): Member => ({
  jid,
  name,
  title: name ?? '',
  phone: null,
  conflict: false,
  addresses: [jid],
  admin: false,
  self: false,
  saidAt: 0,
  ...change,
});
const group = (members: Member[] | null, announcements = false): Group => ({
  count: 9,
  description: null,
  members,
  announcements,
});

test('the people are in the order of WhatsApp, and only equal names need more', () => {
  const phone = '+1 202 555-0101';
  const people = mentionable(
    group([
      member('0@lid', 'Eu Mesmo', { self: true }),
      member('1@lid', null, { phone }),
      member('2@lid', '~Bia', { phone }),
      member('3@lid', '~Caio'),
      member('4@lid', 'Zeca', { phone }),
      member('5@lid', 'Álvaro', { phone }),
      member('6@lid', 'alvaro'),
      member('7@lid', null),
      member('', 'Alguém'),
    ]),
  );
  assert.deepEqual(
    people.map(({ jid, name, detail }) => [jid, name, detail]),
    [
      ['5@lid', 'Álvaro', phone],
      ['6@lid', 'alvaro', 'Número desconhecido'],
      ['4@lid', 'Zeca', null],
      ['2@lid', '~Bia', phone],
      ['3@lid', '~Caio', null],
      ['1@lid', phone, null],
    ],
  );
  const nobody = [null, group(null), group([member(ana, 'Ana')], true)];
  for (const one of nobody) assert.deepEqual(mentionable(one), []);
});

test('a person is found by the beginning of any name, without accents either way', () => {
  const phone = '+55 11 95555-0101';
  const people = mentionable(
    group([
      member('1@lid', 'João Avelar', { phone }),
      member('2@lid', 'Joana'),
      member('3@lid', '~Ávila (obra)'),
      member('4@lid', null, { phone }),
    ]),
  );
  const found = (query: string) =>
    findPeople(people, query).map(({ jid }) => jid[0]);
  assert.deepEqual(found(''), ['2', '1', '3', '4']);
  assert.deepEqual(found('joao'), ['1']);
  assert.deepEqual(found('JOÃ'), ['2', '1']);
  assert.deepEqual(found('av'), ['1', '3']);
  assert.deepEqual(found('obra'), ['3']);
  assert.deepEqual(found('oana'), []);
  // Of who has a name, the number is not looked at.
  for (const number of ['5511', '+5511', '95555', '+55'])
    assert.deepEqual(found(number), ['4'], number);
  const many = Array.from({ length: 900 }, (_, index) =>
    member(`${index}@lid`, `Pessoa ${index}`),
  );
  assert.equal(findPeople(mentionable(group(many)), 'pe').length, 15);
});

test('everyone goes as WhatsApp writes them, beside the people, and with a mark of their own', () => {
  const all = words('[todos], [Ana]', [everyone, ana]);
  assert.deepEqual(asAsked(all), {
    text: '@all, @12025550101',
    mentions: [ana],
    mentionsEveryone: true,
  });
  assert.deepEqual(asAsked(words('[todos]', [everyone])), {
    text: '@all',
    mentionsEveryone: true,
  });
  // WhatsApp would not find them there.
  assert.deepEqual(left(words('_[todos]', [everyone]), '_@todos_', 8), []);
  assert.deepEqual(left(words('_[Ana]'), '_@Ana_', 6), [[1, ana]]);
  // Letters that nobody chose in the list notify nobody.
  assert.equal(asAsked({ text: '@todos @all', mentions: [] }), '@todos @all');
  // In an edit, which has no such mention, they are plain text.
  const name = () => 'Ana';
  assert.deepEqual(asWritten('@all', [everyone], name).mentions, []);
  assert.equal(
    asEdited({ text: '@all oi', mentions: [] }, [everyone]),
    '@all oi',
  );
});

test('only who can mention everyone is offered to, with how many people that notifies', () => {
  const self = (change = {}) =>
    member('0@lid', 'Eu', { self: true, ...change });
  const whole = (
    count: number,
    members: Member[] | null,
    announcements = false,
  ) => wholeGroup({ ...group(members, announcements), count })?.detail ?? null;
  assert.equal(whole(32, [self()]), 'avisa 31 pessoas');
  assert.equal(whole(2, [self()]), 'avisa 1 pessoa');
  assert.equal(whole(33, [self()]), null);
  assert.equal(whole(33, [self({ admin: true })]), 'avisa 32 pessoas');
  // Another one being an administrator, or nobody knowing who the account is, is not enough.
  assert.equal(
    whole(33, [self(), member('1@lid', 'Ana', { admin: true })]),
    null,
  );
  assert.equal(whole(33, [member('1@lid', 'Ana', { admin: true })]), null);
  assert.equal(whole(1, [self()]), null);
  assert.equal(whole(9, null), null);
  assert.equal(whole(9, [self()], true), null);
  assert.equal(wholeGroup(null), null);
});

test('everyone is in sight, and is chosen as the list opens only when there is nobody else', () => {
  const members = [member('1@lid', 'Ana'), member('2@lid', 'Tomás')];
  const [people, whole] = [
    mentionable(group(members)),
    wholeGroup(group(members)),
  ];
  const now = (query: string) => {
    const { found, first } = offered(people, whole, query);
    return [found.map(({ name }) => name), found[first]?.name];
  };
  assert.deepEqual(now(''), [['todos', 'Ana', 'Tomás'], 'Ana']);
  assert.deepEqual(now('to'), [['todos', 'Tomás'], 'Tomás']);
  assert.deepEqual(now('a'), [['todos', 'Ana'], 'Ana']);
  assert.deepEqual(now('TODOS'), [['todos'], 'todos']);
  assert.deepEqual(now('all'), [['todos'], 'todos']);
  assert.deepEqual(now('ana'), [['Ana'], 'Ana']);
  assert.deepEqual(offered(people, null, 'all'), { found: [], first: 0 });
});
