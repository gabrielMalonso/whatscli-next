import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { Recipients } from './recipients.ts';

const row = (jid: string, name: string) => ({
  jid,
  contact: {
    phone: jid.endsWith('@g.us') ? null : `+${jid.split('@')[0]}`,
    labels: [{ field: 'name', value: name, jid }],
  },
  lastMessage: { id: 'm1', fromMe: false, contentType: 'conversation' },
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('recent chats come first, and a search also finds the archived ones', async () => {
  const asked: ReadCommand[] = [];
  const recent = [
    row('12025550101@s.whatsapp.net', 'Capitão'),
    row('120363000000001000@newsletter', 'Canal'),
    row('120363000000001000@g.us', 'Clube'),
  ];
  const recipients = new Recipients(async (command) => {
    asked.push(command);
    return 'archived' in command
      ? recent
      : [...recent, row('12025550109@s.whatsapp.net', 'Árvore')];
  });
  assert.equal(recipients.reading, true);
  await settle();
  const jids = () => recipients.found.rows.map(({ jid }) => jid);
  // Nobody writes to a channel from here.
  assert.deepEqual(jids(), [
    '12025550101@s.whatsapp.net',
    '120363000000001000@g.us',
  ]);
  assert.equal(recipients.reading, false);

  recipients.search('arv');
  await settle();
  assert.deepEqual(jids(), ['12025550109@s.whatsapp.net']);
  recipients.search('0101');
  assert.deepEqual(jids(), ['12025550101@s.whatsapp.net']);
  recipients.search(' ');
  assert.equal(jids().length, 2);
  assert.equal(asked.length, 2);
});

test('a failure is said, and trying again reads', async () => {
  let fails = true;
  const recipients = new Recipients(async () => {
    if (fails) throw { code: 'TIMEOUT', message: 'Sem resposta.' };
    return [row('12025550101@s.whatsapp.net', 'Capitão')];
  });
  await settle();
  assert.equal(recipients.problem, 'Sem resposta.');
  assert.equal(recipients.reading, false);
  fails = false;
  recipients.retry();
  await settle();
  assert.equal(recipients.problem, null);
  assert.equal(recipients.found.rows.length, 1);
});
