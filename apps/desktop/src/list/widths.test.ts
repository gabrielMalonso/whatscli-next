import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { ReadCommand } from '../bridge.ts';
import { People } from '../conversation/people.ts';
import { Widths } from './widths.ts';
import { ListModel } from './model.ts';

const long = 'Uma mensagem que não cabe em uma linha só da lista';
type Row = {
  jid: string;
  text: string;
  fromMe?: boolean;
  mentions?: string[];
  contentType?: string;
};

/** A list over a runtime with these chats. `plain` is one that does not know their texts. */
function setup(rows: Row[], plain = false) {
  const state = {
    plain,
    includes: [] as string[],
    /** What each read of messages waits for. */
    held: new Map<string, Promise<void>>(),
    name: 'Fada',
  };
  const call = async (command: ReadCommand): Promise<unknown> => {
    if (command.command === 'chats') {
      if (command.pinned || command.unread) return [];
      const include = command.include!.at(-1)!;
      state.includes.push(include);
      if (state.plain && include === 'last-message-text')
        throw Object.assign(new Error('?'), { code: 'INVALID_ARGUMENT' });
      return rows.map(({ jid, text, fromMe = false, mentions, ...rest }) => ({
        jid,
        name: jid,
        activity: { timestamp: 1000 },
        lastMessage: {
          id: text,
          fromMe,
          contentType: rest.contentType ?? 'conversation',
          ...(include === 'last-message-text' && {
            text: text.slice(0, 160),
            ...(mentions && { mentions }),
            deletion: null,
            media: null,
          }),
        },
      }));
    }
    if (command.command === 'messages') {
      await state.held.get(command.jid);
      return rows
        .filter(({ jid }) => jid === command.jid)
        .map(({ jid, text, fromMe = false, mentions }) => ({
          id: text,
          jid,
          fromMe,
          text,
          mentions,
          timestamp: 1000,
          participant: jid.endsWith('@g.us') ? '7@lid' : null,
          contentType: 'conversation',
        }));
    }
    if (command.command === 'contact')
      return {
        mapping: { status: 'unknown' },
        contacts: [
          { jid: command.jid, metadata: { name: { value: state.name } } },
        ],
      };
    return [];
  };
  const model = new ListModel(
    call,
    new People((_account, command) => call(command), '1'),
  );
  /** Letters of 7 px in a list with room for 40 of them. */
  const widths = new Widths((text) => text.length * 7, {
    icon: 16,
    space: 8,
    count: 18,
  });
  const twos = () =>
    model.items.flatMap((item) =>
      item.type === 'chat' && widths.two(item, 280) ? [item.chat.jid] : [],
    );
  const rest = async () => {
    for (let count = 0; count < 5; count++) await settle();
  };
  return { model, state, twos, rest, rows };
}

test('the heights come with the list, also of the chats that are not on screen', async () => {
  const { model, twos, rest } = setup([
    { jid: '1@lid', text: long },
    // Longer than what the list has of it.
    { jid: '5@lid', text: `${long} `.repeat(6) },
    { jid: '2@lid', text: 'Obrigado!' },
    // Words that fit alone, and not beside who wrote them or beside the marks.
    { jid: '3@g.us', text: 'x'.repeat(36) },
    { jid: '4@lid', text: 'x'.repeat(36), fromMe: true },
  ]);
  model.show();
  await rest();
  assert.deepEqual(twos(), ['1@lid', '5@lid', '3@g.us', '4@lid']);
  const { items } = model;
  model.look(0, 6);
  await rest();
  assert.equal(model.items, items, 'reading the messages moves nothing');
});

test('a name that is read or changes later moves nothing', async () => {
  const { model, state, twos, rest } = setup([
    { jid: '1@g.us', text: 'Oi @77!', mentions: ['77@lid'] },
  ]);
  state.name = 'Supercalifragilisticoexpialidocioso da Silva Sem Fim';
  model.show();
  await rest();
  const { items } = model;
  model.look(0, 2);
  await rest();
  const [item] = model.items.filter(({ type }) => type === 'chat');
  assert.ok(item?.type === 'chat');
  const said = model.previewOf(item.chat).text.map(({ text }) => text);
  assert.ok(said.join('').includes('Silva'), 'the row shows the name');
  assert.equal(model.items, items);
  assert.deepEqual(twos(), []);
});

test('an older runtime is asked once, and the heights change together when the screen was read', async () => {
  const { model, state, twos, rest, rows } = setup(
    [
      { jid: '1@lid', text: long },
      { jid: '2@lid', text: `${long}.` },
    ],
    true,
  );
  let release = () => {};
  state.held.set('2@lid', new Promise((done) => (release = done)));
  model.show();
  await rest();
  model.change();
  await rest();
  assert.deepEqual(state.includes, [
    'last-message-text',
    'last-message',
    'last-message',
  ]);
  model.look(0, 3);
  await rest();
  assert.deepEqual(twos(), [], 'one of them is still on its way');
  release();
  await rest();
  assert.deepEqual(twos(), ['1@lid', '2@lid']);

  // A new message: the row keeps its height until the text is known.
  rows[1] = { jid: '2@lid', text: 'Oi' };
  state.held.set('2@lid', new Promise((done) => (release = done)));
  model.change();
  await rest();
  model.look(0, 3);
  await rest();
  assert.deepEqual(twos(), ['1@lid', '2@lid']);
  release();
  await rest();
  assert.deepEqual(twos(), ['1@lid']);
});
