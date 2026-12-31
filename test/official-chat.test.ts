import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WAMessage } from 'baileys';
import { CommandError } from '../src/errors.js';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';

/** WhatsApp's own chat, which almost every new account has. */
const official = '0@s.whatsapp.net';
const target = { id: 'FICTIONAL-1', fromMe: false };
const key = 'fictional-key';

const reads: Record<string, unknown>[] = [
  { command: 'chat' },
  { command: 'messages' },
  { command: 'messages', afterId: 'FICTIONAL-1' },
  { command: 'messages-since', since: '1970-01-01', timeZone: 'UTC' },
  { command: 'message-days', month: '1970-01', timeZone: 'UTC' },
  { command: 'incoming' },
  { command: 'search', query: 'Fictional' },
  { command: 'starred' },
  { command: 'pinned-messages' },
];

test("WhatsApp's own chat is read as any other", async (t) => {
  const directory = tempDir(t);
  const store = new Store(directory);
  store.observeChat({ id: official, unreadCount: 2 });
  for (const at of [1, 2])
    store.observeMessage({
      key: { remoteJid: official, id: `FICTIONAL-${at}`, fromMe: false },
      messageTimestamp: at,
      message: { conversation: `Fictional ${at}` },
    } as WAMessage);
  store.close();
  const runtime = createRuntime({ dataDir: directory, connect: false });
  t.after(() => runtime.close());
  const read = async (command: Record<string, unknown>) =>
    JSON.stringify(
      await runtime.execute(parseCommand({ jid: official, ...command })),
    );

  for (const command of reads)
    assert.doesNotMatch(await read(command), /INVALID/, `${command.command}`);
  assert.match(
    await read({ command: 'chat' }),
    /"latestIncoming":\{"id":"FICTIONAL-2"/,
  );
  for (const command of ['messages', 'incoming'])
    assert.match(await read({ command }), /"id":"FICTIONAL-2"/);
  assert.match(
    await read({ command: 'search', query: 'Fictional' }),
    /Fictional 2/,
  );
});

test("nothing is sent or marked in WhatsApp's own chat, and no other new address is read", () => {
  const refuses = (command: Record<string, unknown>) =>
    assert.throws(
      () => parseCommand(command),
      (error) =>
        error instanceof CommandError &&
        error.code === 'INVALID_ARGUMENT' &&
        /^Use an exact JID/.test(error.message),
      `${command.command} ${String(command.jid)}`,
    );
  const other = '12025550101@s.whatsapp.net';
  const file = {
    mime: 'image/png',
    bytes: 1,
    sha256: '0'.repeat(64),
  };
  for (const command of [
    { command: 'send', text: 'Fictional' },
    { command: 'react', target, emoji: '👍' },
    { command: 'edit', target, text: 'Fictional' },
    { command: 'delete', target, for: 'me' },
    { command: 'star', target, value: true },
    { command: 'pin-message', target, value: false },
    { command: 'favorite-sticker', target, value: true },
    { command: 'send-file', path: '/fictional' },
    { command: 'send-media', kind: 'image', ...file },
    { command: 'send-sticker', path: '/fictional' },
    { command: 'send-contact', name: 'Fictional', phone: '+12025550101' },
    { command: 'forward', source: { jid: other, ...target } },
    { command: 'pin', value: true },
    { command: 'archive', value: true },
    { command: 'mark-read', value: true },
  ])
    refuses({ jid: official, key, ...command });
  refuses({
    command: 'forward',
    jid: other,
    key,
    source: { jid: official, ...target },
  });
  refuses({ command: 'profile-pictures', jids: [official] });
  for (const jid of [
    '00@s.whatsapp.net',
    '0:1@s.whatsapp.net',
    '0@lid',
    '0@g.us',
    'status@broadcast',
  ])
    for (const command of reads) refuses({ jid, ...command });
  assert.deepEqual(
    parseCommand({
      command: 'download',
      jid: official,
      messageId: 'FICTIONAL-1',
      stream: true,
    }),
    {
      command: 'download',
      jid: official,
      messageId: 'FICTIONAL-1',
      stream: true,
    },
  );
});
