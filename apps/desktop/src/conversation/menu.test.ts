import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act, ActionCommand } from '../bridge.ts';
import { Doings } from '../actions/doing.ts';
import { newFavoring } from '../stickers/favoring.ts';
import { hearting, menuOf, pinnedMenu, starring, unreact } from './menu.ts';
import { pinKey, readMessages } from './message.ts';

const jid = '12025550101@s.whatsapp.net';
const [plain, starred, waiting] = readMessages(
  [
    { id: 'a', contentType: 'conversation', text: 'Oi', timestamp: 2 },
    {
      id: 'b',
      contentType: 'conversation',
      text: 'Oi',
      timestamp: 1,
      starred: true,
    },
    { id: 'c', contentType: null },
  ],
  jid,
) as [never, never, never];

function setup() {
  const asked: ActionCommand[] = [];
  const account = '12025550100';
  const act: Act = async (_account, command) => {
    asked.push(command);
    return { appStateResponse: { status: 'version-matched' } };
  };
  const doings = new Doings(act);
  const doing = doings.of(account);
  const call = async () => null;
  const acting = {
    chat: { account: '12025550100', jids: [jid], movedOn: () => false },
    online: true,
    doing,
    favoring: newFavoring(account, doing, call),
    changing: doing.changing(),
    pinned: new Set<string>(),
    reread: async () => {},
  };
  return { asked, acting };
}

test('the star of the menu does the reverse of what the message has', () => {
  const { acting } = setup();
  const nothing = () => {};
  const labels = (message: never) =>
    menuOf(message, acting, {
      copied: 'Oi',
      onInfo: nothing,
      onReact: nothing,
      onReply: nothing,
      onForward: nothing,
      onPin: nothing,
      onEdit: nothing,
      onDelete: nothing,
    })
      .map(({ label }) => label)
      .slice(8);
  const [answer, copy, forward] = ['Responder', 'Copiar', 'Encaminhar'];
  assert.deepEqual(labels(plain), [
    answer,
    copy,
    forward,
    'Fixar',
    'Favoritar',
    'Apagar',
  ]);
  assert.equal(labels(starred)[4], 'Desfavoritar');
  assert.ok(!labels(waiting).includes('Favoritar'));
});

test('an emoji of the person reacts as the first six do, and the one that is there comes off', async () => {
  const { asked, acting } = setup();
  const nothing = () => {};
  const [message] = readMessages(
    [
      {
        id: 'a',
        contentType: 'conversation',
        text: 'Oi',
        timestamp: 2,
        reactions: [{ emoji: '✅', fromMe: true, sender: null, timestamp: 3 }],
      },
    ],
    jid,
  );
  const items = menuOf(message!, acting, {
    copied: null,
    onInfo: nothing,
    onReact: nothing,
    onReply: nothing,
    onForward: nothing,
    onPin: nothing,
    onEdit: nothing,
    onDelete: nothing,
  });
  const { own } = items.find((item) => 'own' in item)!;
  for (const [emoji, mine] of [
    ['✅', true],
    ['❌', false],
  ] as const) {
    const item = own(emoji);
    assert.ok('mine' in item);
    assert.equal(item.mine, mine);
    item.run();
    await new Promise(setImmediate);
  }
  assert.deepEqual(
    asked.map((command) => ({ ...command, key: '', target: '' })),
    [{ remove: true }, { emoji: '❌' }].map((what) => ({
      command: 'react',
      key: '',
      jid,
      target: '',
      ...what,
      waitAckMs: 5000,
    })),
  );
});

test('several are starred, and unstarred only when all of them are', async () => {
  const { asked, acting } = setup();
  const both = starring([starred, plain], acting)!;
  assert.equal(both.label, 'Favoritar');
  both.run();
  await new Promise(setImmediate);
  // The one that has it already is not asked for.
  assert.deepEqual(
    asked.map((command) => [
      command.command,
      'target' in command && command.target.id,
    ]),
    [['star', 'a']],
  );
  assert.equal(starring([starred], acting)!.label, 'Desfavoritar');
  assert.equal(starring([starred, waiting], acting), null);
  // Nothing is chosen yet.
  assert.equal(starring([], acting)!.label, 'Favoritar');
});

test('a pinned message is unpinned from its menu and from the bar, in a group with its author', async () => {
  const { asked, acting } = setup();
  const [group, author] = ['120363000000000001@g.us', '900000001@lid'];
  const [one] = readMessages(
    [
      {
        id: 'g',
        jid: group,
        participant: author,
        contentType: 'conversation',
        text: 'Oi',
        timestamp: 2,
      },
    ],
    group,
  );
  const inGroup = {
    ...acting,
    chat: { ...acting.chat, jids: [group] },
    pinned: new Set([pinKey(one!)]),
  };
  const nothing = () => {};
  const menu = menuOf(one!, inGroup, {
    copied: null,
    onInfo: nothing,
    onReact: nothing,
    onReply: nothing,
    onForward: nothing,
    onPin: () => assert.fail('it is pinned already'),
    onEdit: nothing,
    onDelete: nothing,
  });
  const bar = pinnedMenu(one!, inGroup, nothing);
  assert.deepEqual(
    bar.map(({ label }) => label),
    ['Desafixar', 'Ir para a mensagem'],
  );
  for (const items of [menu, bar]) {
    const unpin = items.find(({ label }) => label === 'Desafixar')!;
    assert.ok('run' in unpin);
    unpin.run();
    await new Promise(setImmediate);
    const { key: _, ...command } = asked.pop()!;
    assert.deepEqual(command, {
      command: 'pin-message',
      jid: group,
      target: { id: 'g', fromMe: false, participant: author },
      value: false,
      waitAckMs: 5000,
    });
    // This runtime confirms nothing here, so the next one starts anew.
    acting.doing.pinsSeen([group], new Set());
  }
});

test('a message stored twice is pinned in both, and one of the account is another', () => {
  const { acting } = setup();
  const lid = '900000001@lid';
  const row = {
    contentType: 'conversation',
    text: 'Oi',
    timestamp: 2,
    id: 'd',
  };
  const [copy, own] = readMessages([row, { ...row, fromMe: true }], lid);
  const [listed] = readMessages([row], jid);
  const inBoth = {
    ...acting,
    chat: { ...acting.chat, jids: [jid, lid] },
    pinned: new Set([pinKey(listed!)]),
  };
  const nothing = () => {};
  const labels = [copy, own].map((message) =>
    menuOf(message!, inBoth, {
      copied: null,
      onInfo: nothing,
      onReact: nothing,
      onReply: nothing,
      onForward: nothing,
      onPin: nothing,
      onEdit: nothing,
      onDelete: nothing,
    })
      .map(({ label }) => label)
      .filter((label) => /ixar$/.test(label)),
  );
  assert.deepEqual(labels, [['Desafixar'], ['Fixar']]);
});

test('a reaction is taken off once, and never where the runtime would refuse', async () => {
  const { asked, acting } = setup();
  assert.equal(unreact(waiting, acting), null);
  unreact(plain, acting)!();
  assert.equal(unreact(plain, acting), null);
  await new Promise(setImmediate);
  assert.ok(unreact(plain, acting));
  assert.deepEqual(
    asked.map((command) => 'remove' in command && command.remove),
    [true],
  );
});

test('the sticker of a message goes to the favorites from its menu, in words apart from the star', () => {
  const { acting } = setup();
  const label = (media: object | null, change: object = {}) => {
    const [message] = readMessages(
      [
        {
          id: 'a',
          contentType: 'stickerMessage',
          timestamp: 1,
          media,
          ...change,
        },
      ],
      jid,
    );
    return hearting(message!, acting)?.label ?? null;
  };
  const sticker = (favorite: unknown) => ({
    sticker: { sha256: 'a'.repeat(64), favorite },
  });
  const add = 'Adicionar figurinha às favoritas';
  assert.equal(label(sticker(false)), add);
  assert.equal(label(sticker(true)), 'Tirar figurinha das favoritas');
  // Nobody knows, and to add it again does no harm.
  assert.equal(label(sticker(null)), add);
  // An older runtime, or a sticker that can be none.
  assert.equal(label({}), null);
  assert.equal(label(null), null);
  assert.equal(label(sticker(true), { deletion: { source: 'revoke' } }), null);
});
