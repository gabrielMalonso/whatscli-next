import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionCommand } from '../bridge.ts';
import { Doing } from '../actions/doing.ts';
import { menuOf, starring } from './menu.ts';
import { readMessages } from './message.ts';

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
  const doing = new Doing(async (_account, command) => {
    asked.push(command);
    return { appStateResponse: { status: 'version-matched' } };
  }, '12025550100');
  const acting = {
    chat: { account: '12025550100', jids: [jid], movedOn: () => false },
    online: true,
    doing,
    changing: doing.changing(),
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
      onReply: nothing,
      onForward: nothing,
      onKey: nothing,
      onPin: nothing,
      onEdit: nothing,
      onDelete: nothing,
    })
      .map(({ label }) => label)
      .slice(6);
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
