import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import type { Store } from '../src/store.js';
import {
  bob,
  fixture,
  group,
  lid,
  me,
  pn,
  refusal,
  text,
} from './fixtures/send-runtime.js';
import { sdkMessage } from './helpers.js';

const now = Math.floor(Date.now() / 1000);
const other = '900000000000203@lid';
const quote = {
  stanzaId: 'fictional-quoted',
  participant: bob,
  quotedMessage: { conversation: 'Fictional question' },
};
const at = (jid: string) => `@${jid.split('@')[0]}`;

const own = (jid: string, id: string, extra: Partial<WAMessage> = {}) =>
  text(jid, id, { fromMe: true }, { messageTimestamp: now - 60, ...extra });
const seed = (store: Store) => {
  for (const jid of [lid, group])
    store.observeMessage(
      own(jid, 'recent', {
        message: {
          extendedTextMessage: {
            text: `Fictional typo ${at(bob)} ${at(other)}`,
            contextInfo: { ...quote, mentionedJid: [bob, other] },
          },
        },
      }),
      false,
    );
};
const edit = (
  overrides: Partial<Extract<Command, { command: 'edit' }>> = {},
): Command =>
  ({
    command: 'edit',
    key: 'edit-1',
    jid: lid,
    target: { id: 'recent', fromMe: true },
    text: `Fictional fix ${at(bob)}`,
    ...overrides,
  }) as Command;

const phoneEdit = (jid: string, words: string, ahead: number): WAMessage => ({
  key: { remoteJid: jid, id: 'phone-edit', fromMe: true },
  messageTimestamp: now + ahead,
  message: {
    protocolMessage: {
      key: { remoteJid: jid, id: 'recent', fromMe: true },
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
      editedMessage: { conversation: words },
      timestampMs: (now + ahead) * 1000,
    },
  },
});

type Fixture = ReturnType<typeof fixture>;
type Row = {
  id: string;
  text: string | null;
  edited?: true;
  mentions?: string[];
  quote: { text: string } | null;
  timestamp: number;
};
const rows = async (f: Fixture, jid = lid) =>
  (await f.rows(jid)) as unknown as Row[];
const shown = async (f: Fixture, jid = lid, id = 'recent') => {
  const row = (await rows(f, jid)).find((one) => one.id === id)!;
  return [row.text, row.edited, row.mentions, row.quote?.text];
};
const before = [
  `Fictional typo ${at(bob)} ${at(other)}`,
  undefined,
  [bob, other],
  'Fictional question',
];
const after = [`Fictional fix ${at(bob)}`, true, [bob], 'Fictional question'];
const found = async (f: Fixture, query: string) =>
  (
    (await f.runtime.execute({
      command: 'search',
      jid: lid,
      query,
      limit: 10,
      offset: 0,
    } as Command)) as Row[]
  ).map(({ id }) => id);

test('the new text shows only once the server accepts it, with the quote and the mentions still in it', async () => {
  let early = false;
  const f = fixture({
    seed,
    send: async (id) => {
      const intent = await f.request(`edit-${f.sends.length}`);
      assert.equal(intent?.messageId, id);
      assert.equal(intent?.attempt, 'uncertain');
      if (early) f.ack(group, id);
    },
  });
  try {
    const listed = (await rows(f)).map(({ id }) => id);
    const chat = () => f.runtime.execute({ command: 'chat', jid: lid });
    const state = await chat();
    const first = await f.send(edit());
    assert.equal(first.acceptance, 'unknown');
    // As WhatsApp Web sends it: without the quote.
    assert.deepEqual(f.sends[0]!.slice(0, 2), [
      lid,
      {
        text: `Fictional fix ${at(bob)}`,
        linkPreview: null,
        mentions: [bob],
        edit: { remoteJid: lid, id: 'recent', fromMe: true },
      },
    ]);
    // Until then nothing changes, and the envelope is no message of its own.
    const waiting = async () => {
      assert.deepEqual(await shown(f), before);
      assert.deepEqual(
        (await rows(f)).map(({ id }) => id),
        listed,
      );
      assert.deepEqual(await found(f, 'fictional fix'), []);
      assert.deepEqual(await chat(), state);
    };
    await waiting();
    f.ack(group, first.messageId!);
    f.ack(lid, first.messageId!, { error: '479' });
    await waiting();
    f.ack(lid, first.messageId!);
    assert.deepEqual(await shown(f), after);
    assert.deepEqual(await found(f, 'fictional fix'), ['recent']);
    assert.deepEqual(await found(f, 'fictional typo'), []);
    // The same key returns its record, and only for the same text.
    assert.equal((await f.send(edit())).messageId, first.messageId);
    await assert.rejects(f.send(edit({ text: 'Fictional other' })), {
      code: 'KEY_CONFLICT',
    });
    assert.equal(f.sends.length, 1);
    // The answer can come before the SDK returns.
    early = true;
    await f.send(edit({ key: 'edit-2', jid: group }));
    assert.deepEqual(await shown(f, group), after);
    assert.equal((await rows(f, group)).length, 3);
  } finally {
    await f.close();
  }
});

test('an edit that failed is never sent again; a late answer counts, but not over a newer edit', async () => {
  const f = fixture({
    seed,
    send: () => {
      throw new Error('PRIVATE_SDK_ERROR');
    },
  });
  const first = await f.send(edit());
  const second = await f.send(edit({ key: 'edit-2', jid: group }));
  assert.equal(first.attempt, 'uncertain');
  await f.close();
  const again = fixture({ directory: f.directory });
  try {
    assert.equal((await again.send(edit())).messageId, first.messageId);
    assert.equal(again.sends.length, 0);
    assert.deepEqual(await shown(again), before);
    // Meanwhile the phone edited the one in the group.
    again.ev.emit('messages.upsert', {
      type: 'append',
      messages: [phoneEdit(group, 'Fictional phone fix', 60)],
    });
    again.ack(lid, first.messageId!);
    again.ack(group, second.messageId!);
    assert.deepEqual(await shown(again), after);
    assert.equal((await shown(again, group))[0], 'Fictional phone fix');
  } finally {
    await again.close();
  }
});

test('an edit mentions someone new of the group, and goes on with who was there', async () => {
  // The other one left the group after the message.
  const f = fixture({
    seed,
    group: {
      participants: [
        { id: bob, admin: null },
        { id: lid, admin: null },
      ],
    },
  });
  const words = `Fictional fix ${at(other)} ${at(lid)}`;
  const ask = (key: string, mentions: string[], text = words) =>
    f.send(
      parseCommand({
        ...edit({ key, jid: group }),
        text: { text, mentions },
      }),
    );
  try {
    const { messageId } = await ask('edit-1', [other, lid]);
    assert.equal(f.groupQueries(), 1);
    const [, content] = f.sends[0]!;
    assert.deepEqual((content as { mentions: string[] }).mentions, [
      other,
      lid,
    ]);
    f.ack(group, messageId!);
    const now = [words, true, [other, lid], 'Fictional question'];
    assert.deepEqual(await shown(f, group), now);
    await assert.rejects(ask('edit-1', [lid]), { code: 'KEY_CONFLICT' });

    const stranger = '900000000000299@lid';
    const text = `Fictional ${at(stranger)}`;
    await assert.rejects(
      ask('edit-2', [stranger], text),
      refusal('mentioned-not-in-group'),
    );
    assert.equal(await f.request('edit-2'), null);
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('in a group the first participant receipt also proves the edit', async () => {
  const f = fixture({ seed });
  try {
    const { messageId } = await f.send(edit({ jid: group }));
    assert.deepEqual(await shown(f, group), before);
    f.ev.emit('message-receipt.update', [
      {
        key: {
          remoteJid: group,
          id: messageId!,
          fromMe: true,
          participant: bob,
        },
        receipt: { userJid: bob, receiptTimestamp: now },
      },
    ]);
    assert.deepEqual(await shown(f, group), after);
  } finally {
    await f.close();
  }
});

test('what WhatsApp would not let a person edit is refused before anything is recorded', async () => {
  const f = fixture({
    route: lid,
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
      for (const message of [
        own(lid, 'old', { messageTimestamp: now - 15 * 60 - 5 }),
        own(lid, 'document', {
          message: { documentMessage: { caption: 'Fictional caption' } },
        }),
        own(lid, 'no caption', { message: { imageMessage: {} } }),
        own(lid, 'view once', {
          message: {
            viewOnceMessageV2: {
              message: { imageMessage: { caption: 'Fictional caption' } },
            },
          },
        }),
        own(lid, 'forwarded', {
          message: {
            extendedTextMessage: {
              text: 'Fictional chain',
              contextInfo: { isForwarded: true, forwardingScore: 1 },
            },
          },
        }),
      ])
        store.observeMessage(message, false);
    },
  });
  try {
    for (const [id, fromMe, reason, words] of [
      ['theirs', false, 'not-own-message', 'Fictional fix'],
      ['old', true, 'too-old-to-edit', 'Fictional fix'],
      ['document', true, 'not-editable', 'Fictional fix'],
      ['no caption', true, 'not-editable', 'Fictional fix'],
      ['view once', true, 'not-editable', 'Fictional fix'],
      ['forwarded', true, 'forwarded-message', 'Fictional fix'],
      ['recent', true, 'same-text', before[0] as string],
      ['missing', true, undefined, 'Fictional fix'],
    ] as const)
      await assert.rejects(
        f.send(edit({ target: { id, fromMe }, text: words })),
        refusal(reason),
      );
    assert.equal(await f.request('edit-1'), null);
    assert.equal(f.sends.length, 0);
    // The number of the person reaches the message under the LID.
    const waited = await f.send(edit({ jid: pn }));
    f.ack(lid, waited.messageId!);
    // It can be edited again, and deleted.
    await f.send(edit({ key: 'edit-2', text: 'Fictional second' }));
    f.ack(lid, (await f.request('edit-2'))!.messageId!);
    assert.deepEqual(await shown(f), [
      'Fictional second',
      true,
      undefined,
      'Fictional question',
    ]);
    // An edit accepted after the deletion does not bring the text back.
    const late = await f.send(edit({ key: 'edit-3', text: 'Fictional third' }));
    const deletion = await f.send({
      command: 'delete',
      key: 'delete-1',
      jid: lid,
      target: { id: 'recent', fromMe: true },
      for: 'everyone',
    });
    f.ack(lid, deletion.messageId!);
    f.ack(lid, late.messageId!);
    assert.equal((await shown(f))[0], null);
    assert.deepEqual(await found(f, 'fictional third'), []);
  } finally {
    await f.close();
  }
});

test('an edit that no device would show is refused: the phone edited with a clock ahead', async () => {
  const f = fixture({ seed });
  try {
    f.ev.emit('messages.upsert', {
      type: 'append',
      messages: [phoneEdit(lid, 'Fictional ahead', 600)],
    });
    await assert.rejects(f.send(edit()), refusal('edited-later'));
    assert.equal(await f.request('edit-1'), null);
    assert.equal((await shown(f))[0], 'Fictional ahead');
  } finally {
    await f.close();
  }
});

test('the first text can come back while an edit may be out there, and the last one asked for wins', async () => {
  const f = fixture({
    seed: (store) => {
      seed(store);
      store.observeMessage(
        own(lid, 'devices', {
          message: {
            extendedTextMessage: {
              text: `Fictional ${at(bob)}`,
              contextInfo: {
                mentionedJid: [bob.replace('@', ':7@'), bob, '(x@lid', '@lid'],
              },
            },
          },
        }),
        false,
      );
    },
  });
  try {
    const first = await f.send(edit());
    const back = await f.send(
      edit({ key: 'edit-2', text: before[0] as string }),
    );
    f.ack(lid, back.messageId!);
    f.ack(lid, first.messageId!);
    assert.equal((await shown(f))[0], before[0]);
    // Two asked for at once keep their order too.
    const twice = await Promise.all(
      ['Fictional one', 'Fictional two'].map((words, index) =>
        f.send(edit({ key: `twice-${index}`, text: words })),
      ),
    );
    for (const { messageId } of twice) f.ack(lid, messageId!);
    assert.equal((await shown(f))[0], 'Fictional two');
    // Odd mentions do not stop the edit, and one with a device still counts.
    await f.send(
      edit({
        key: 'odd',
        target: { id: 'devices', fromMe: true },
        text: `Fictional fix ${at(bob)}`,
      }),
    );
    assert.deepEqual((f.sends.at(-1)![1] as { mentions?: string[] }).mentions, [
      bob,
    ]);
  } finally {
    await f.close();
  }
});

test('a caption is edited alone, and the file, the quote and a mention stay', async () => {
  const mediaKey = Buffer.alloc(32, 5);
  const f = fixture({
    seed: (store) => {
      for (const [id, type] of [
        ['photo', 'imageMessage'],
        ['clip', 'videoMessage'],
      ] as const)
        store.observeMessage(
          own(lid, id, {
            message: {
              [type]: {
                mimetype: 'fictional/file',
                mediaKey,
                caption: `Fictional typo ${at(bob)}`,
                contextInfo: { ...quote, mentionedJid: [bob] },
              },
            },
          }),
          false,
        );
    },
  });
  try {
    for (const [id, type] of [
      ['photo', 'imageMessage'],
      ['clip', 'videoMessage'],
    ] as const) {
      const target = { id, fromMe: true };
      const { messageId } = await f.send(edit({ key: id, target }));
      // What the SDK makes of it goes out: the caption, and no file.
      const sent = await sdkMessage(me, ...f.sends.at(-1)!);
      const protocol = sent.message?.protocolMessage;
      assert.equal(
        protocol?.type,
        proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
      );
      assert.equal(protocol?.key?.id, id);
      assert.deepEqual(JSON.parse(JSON.stringify(protocol?.editedMessage)), {
        [type]: {
          caption: `Fictional fix ${at(bob)}`,
          contextInfo: { mentionedJid: [bob] },
        },
      });
      f.ack(lid, messageId!);
      assert.deepEqual(await shown(f, lid, id), after);
      const row = (await rows(f)).find((one) => one.id === id) as unknown as {
        contentType: string;
        media: { mimetype: string } | null;
      };
      assert.equal(row.contentType, type);
      assert.ok(row.media);
    }
  } finally {
    await f.close();
  }
});

test('the time of an edit is the one the others see: after the route, not before', async () => {
  const f = fixture({
    route: lid,
    seed: (store) => {
      seed(store);
      store.observeMapping(pn, lid, 'lid-mapping.update');
    },
    // The phone edits the message while the CLI asks for the route.
    onRoute: async () => {
      f.ev.emit('messages.upsert', {
        type: 'append',
        messages: [
          phoneEdit(lid, 'Fictional phone fix', Date.now() / 1000 - now),
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  });
  try {
    const { messageId } = await f.send(edit({ jid: pn }));
    assert.equal((await shown(f))[0], 'Fictional phone fix');
    f.ack(lid, messageId!);
    assert.equal((await shown(f))[0], after[0]);
  } finally {
    await f.close();
  }
});

test('an edit names one exact message and its new text', () => {
  const command = edit() as unknown as Record<string, unknown>;
  assert.deepEqual(parseCommand(command), command);
  for (const change of [
    { text: '' },
    { text: undefined },
    { text: 'a'.repeat(65537) },
    { target: { id: 'recent' } },
    { jid: 'someone' },
  ])
    assert.throws(() => parseCommand({ ...command, ...change }));
});
