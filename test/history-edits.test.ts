import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { proto } from 'baileys';
import { GROUP, T0, jids, offlineSdk, stanza } from './sdk-shapes/harness.js';
import { cliRuntime } from './sdk-shapes/ingest.js';

const { RECENT } = proto.HistorySync.HistorySyncType;
const { HISTORY_SYNC_NOTIFICATION, MESSAGE_EDIT } =
  proto.Message.ProtocolMessage.Type;

/** What the pinned SDK emits when the phone of the account sends these group messages as history. */
async function historySync(messages: proto.IWebMessageInfo[]) {
  const sdk = await offlineSdk();
  try {
    const history = proto.HistorySync.encode({
      syncType: RECENT,
      conversations: [
        { id: GROUP, messages: messages.map((message) => ({ message })) },
      ],
      phoneNumberToLidMappings: [{ pnJid: jids.anaPn, lidJid: jids.anaLid }],
    }).finish();
    const attrs = {
      id: 'FICTIONAL-HISTORY',
      from: jids.phonePn,
      category: 'peer',
    };
    const protocolMessage = {
      type: HISTORY_SYNC_NOTIFICATION,
      historySyncNotification: {
        syncType: RECENT,
        initialHistBootstrapInlinePayload: deflateSync(history),
      },
    };
    const phone = await sdk.device(jids.meDevicePn);
    await sdk.receive(
      await stanza(phone, jids.meDevicePn, attrs, { protocolMessage }),
    );
    return sdk.events;
  } finally {
    await sdk.close();
  }
}

/** A group message of the history: its author is only outside the key. */
const from = (
  participant: string | null,
  id: string,
  message: proto.IMessage,
  messageTimestamp: number,
): proto.IWebMessageInfo => ({
  key: { remoteJid: GROUP, fromMe: false, id },
  ...(participant ? { participant } : {}),
  messageTimestamp,
  message,
});

test('an edit from history sync replaces only a message of its own author', async () => {
  const bob = '200000000000102@lid';
  const cases = [
    ['same author', jids.anaLid, jids.anaLid, 'corrected'],
    ['same person by number', jids.anaLid, jids.anaPn, 'corrected'],
    ['another author', jids.anaLid, bob, 'original'],
    ['edit without author', jids.anaLid, null, 'original'],
    ['original without author', null, bob, 'original'],
  ] as const;
  const history = cases.flatMap(([name, author, editor]) =>
    ['after', 'before'].flatMap((order) => {
      const id = `${name}, ${order}`;
      const original = from(author, id, { conversation: 'original' }, T0 - 90);
      const edit = from(
        editor,
        `edit of ${id}`,
        {
          protocolMessage: {
            type: MESSAGE_EDIT,
            key: { remoteJid: GROUP, fromMe: true, id },
            editedMessage: { conversation: 'corrected' },
            timestampMs: (T0 - 60) * 1000,
          },
        },
        T0 - 60,
      );
      return order === 'after' ? [original, edit] : [edit, original];
    }),
  );
  const cli = cliRuntime();
  try {
    cli.replay(await historySync(history));
    const rows = await cli.messages(GROUP);
    for (const [name, author, editor, text] of cases)
      for (const order of ['after', 'before']) {
        const id = `${name}, ${order}`;
        const row = rows.find((message) => message.id === id);
        assert.deepEqual([row?.participant, row?.text], [author, text], id);
        // One that replaces nothing stays a row of who wrote it.
        const edit = rows.find((message) => message.id === `edit of ${id}`);
        assert.equal(
          edit?.participant,
          text === 'corrected' ? undefined : editor,
        );
      }
  } finally {
    await cli.close();
  }
});
