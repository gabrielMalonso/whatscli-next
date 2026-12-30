import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandError } from '../src/errors.js';
import { parseCommand } from '../src/protocol.js';
import {
  blocks,
  daemon,
  group as mediaGroup,
  photo,
} from './fixtures/media-daemon.js';
import {
  bob,
  fixture,
  group,
  lid,
  pn,
  refusal,
} from './fixtures/send-runtime.js';

const at = (jid: string) => `@${jid.split('@')[0]}`;
const said = `Oi ${at(bob)} e ${at(lid)}!`;
const mention = (
  text: string = said,
  mentions: unknown = [bob, lid],
  more: object = {},
) =>
  parseCommand({
    command: 'send',
    jid: group,
    key: 'mention-1',
    text: { text, mentions },
    ...more,
  });
const people = [
  { id: bob, admin: null },
  { id: lid, admin: null, phoneNumber: pn },
];
const code = (expected: string) => (error: unknown) => {
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, expected);
  return true;
};

test('a message mentions people of its group once, also as an answer', async () => {
  const f = fixture({ group: { participants: people } });
  try {
    const quote = { id: 'mine', fromMe: true };
    const sent = await f.send(mention(said, [bob, lid], { quote }));
    assert.equal(sent.attempt, 'sdk-returned');
    assert.equal(f.groupQueries(), 1);
    const { text, contextInfo } = f.generated[0]!.message!.extendedTextMessage!;
    assert.equal(text, said);
    assert.deepEqual(contextInfo!.mentionedJid, [bob, lid]);
    assert.equal(contextInfo!.stanzaId, 'mine');
    assert.deepEqual((await f.request('mention-1'))!.operation, {
      kind: 'send',
      jid: group,
      text: said,
      mentions: [bob, lid],
      quote,
    });
    const row = (await f.rows(group)).find(({ id }) => id === sent.messageId);
    assert.deepEqual((row as { mentions?: string[] }).mentions, [bob, lid]);

    const again = await f.send(mention(said, [bob, lid], { quote }));
    assert.equal(again.messageId, sent.messageId);
    // The same words that name somebody else, or nobody, are another message.
    for (const other of [
      mention(said, [bob], { quote }),
      parseCommand({ ...mention(), mentions: undefined, quote }),
    ])
      await assert.rejects(f.send(other), code('KEY_CONFLICT'));
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('who is not in the group, or is there under another JID, is not mentioned', async () => {
  for (const [options, command, reason] of [
    [{ participants: [people[1]!] }, mention(), 'mentioned-not-in-group'],
    [{ participants: people }, mention(at(pn), [pn]), 'mentioned-not-in-group'],
    [
      { participants: people, isCommunityAnnounce: true },
      mention(),
      'community-announcement-group',
    ],
    [null, mention(), 'group-not-verified'],
  ] as const) {
    const f = fixture({ group: options && ({ ...options } as never) });
    try {
      await assert.rejects(f.send(command), refusal(reason));
      assert.equal(await f.request('mention-1'), null);
      assert.equal(f.sends.length, 0);
    } finally {
      await f.close();
    }
  }
});

test('a mention that the text does not write, or that is not exact, is refused', () => {
  for (const [text, mentions] of [
    [said, []],
    [said, bob],
    [said, [bob, group]],
    [said, [bob, 7]],
    // Twice, or one `@` for a number and for a LID.
    [said, [bob, bob]],
    [at(pn), [pn, pn.replace('s.whatsapp.net', 'lid')]],
    ['Oi', [bob]],
    [`Oi ${at(bob)}7`, [bob]],
    [bob, [bob]],
    ['', [bob]],
  ] as const)
    assert.throws(() => mention(text, mentions), code('INVALID_ARGUMENT'));
  assert.throws(
    () => mention(said, [bob, lid], { jid: lid }),
    code('INVALID_ARGUMENT'),
  );
  assert.throws(
    () =>
      parseCommand({
        ...mention(),
        text: { text: said, mentions: [bob], all: true },
      }),
    code('INVALID_ARGUMENT'),
  );
});

test('the caption of a file mentions people, and names them in its record', async () => {
  const runtime = await daemon([]);
  const ana = '123450002@lid';
  const caption = (mentions: string[]) => ({
    jid: mediaGroup,
    caption: { text: mentions.map(at).join(' '), mentions },
  });
  try {
    // Heard before any byte is asked for.
    const refused = runtime.send(caption(['123450003@lid']));
    assert.partialDeepStrictEqual(await refused.line(), {
      ok: false,
      code: 'PRECONDITION_FAILED',
      details: {
        reason: 'mentioned-not-in-group',
        mentions: ['123450003@lid'],
      },
    });
    const sending = runtime.send(caption([ana]));
    assert.partialDeepStrictEqual(await sending.line(), { ready: true });
    sending.socket.write(blocks(photo));
    const { data } = await sending.answer();
    assert.partialDeepStrictEqual(data, {
      attempt: 'sdk-returned',
      operation: { kind: 'send-media', caption: at(ana), mentions: [ana] },
    });
    const { content } = await runtime.until(({ sent }) => !!sent);
    assert.partialDeepStrictEqual(content!.imageMessage, {
      caption: at(ana),
      contextInfo: { mentionedJid: [ana] },
    });
    const other = runtime.send({ jid: mediaGroup, caption: at(ana) });
    assert.partialDeepStrictEqual(await other.line(), { code: 'KEY_CONFLICT' });
  } finally {
    await runtime.stop();
  }
});

/** A group of so many people, with this account as one of them. */
const crowd = (size: number, self: object | null) => ({
  participants: [
    ...(self ? [{ id: '900000000000299@lid', admin: null, ...self }] : []),
    ...Array.from({ length: size - (self ? 1 : 0) }, (_, index) => ({
      id: `${800000000000000 + index}@lid`,
      // That somebody else is one says nothing of this account.
      admin: index ? null : 'superadmin',
    })),
  ],
});
const all = (text = 'Oi @all', more: object = {}) =>
  parseCommand({
    command: 'send',
    jid: group,
    key: 'mention-1',
    text: { text, mentionsEveryone: true, ...more },
  });

test('a message mentions everyone in its group, with the mark of WhatsApp and no JID', async () => {
  const f = fixture({ group: crowd(3, {}) as never });
  try {
    const sent = await f.send(all());
    assert.equal(sent.attempt, 'sdk-returned');
    assert.equal(f.groupQueries(), 1);
    const { text, contextInfo } = f.generated[0]!.message!.extendedTextMessage!;
    assert.equal(text, 'Oi @all');
    assert.equal(contextInfo!.nonJidMentions, 1);
    assert.equal(contextInfo!.mentionedJid?.length ?? 0, 0);
    assert.deepEqual((await f.request('mention-1'))!.operation, {
      kind: 'send',
      jid: group,
      text: 'Oi @all',
      mentionsEveryone: true,
    });
    const row = (await f.rows(group)).find(({ id }) => id === sent.messageId);
    assert.partialDeepStrictEqual(row, { mentionsEveryone: true });
    assert.ok(!('mentions' in row!));

    assert.equal((await f.send(all())).messageId, sent.messageId);
    // The same words as plain text notify nobody, so they are another message.
    const plain = { ...all(), mentionsEveryone: undefined };
    await assert.rejects(f.send(plain as never), code('KEY_CONFLICT'));
    assert.equal(f.sends.length, 1);
  } finally {
    await f.close();
  }
});

test('in a large group only a known administrator mentions everyone', async () => {
  const large = 'only-admins-mention-everyone';
  for (const [options, reason] of [
    [crowd(32, {}), null],
    // Below the limit nobody needs to be one.
    [crowd(32, null), null],
    [crowd(33, {}), large],
    [crowd(33, { admin: 'admin' }), null],
    [crowd(33, { admin: 'superadmin' }), null],
    [crowd(33, { id: '12025550199@s.whatsapp.net', admin: 'admin' }), null],
    [crowd(33, null), 'administrator-unknown'],
    [
      { ...crowd(3, {}), isCommunityAnnounce: true },
      'community-announcement-group',
    ],
    [null, 'group-not-verified'],
  ] as const) {
    const f = fixture({ group: options as never });
    try {
      if (reason) {
        await assert.rejects(f.send(all()), refusal(reason));
        assert.equal(await f.request('mention-1'), null);
      } else await f.send(all());
      assert.equal(f.sends.length, reason ? 0 : 1);
    } finally {
      await f.close();
    }
  }
});

test('people and everyone go in one message, and the caption of a file takes everyone too', async () => {
  const f = fixture({ group: { participants: people } });
  try {
    await f.send(all(`${at(bob)} @all`, { mentions: [bob] }));
    assert.partialDeepStrictEqual(f.generated[0]!.message, {
      extendedTextMessage: {
        contextInfo: { mentionedJid: [bob], nonJidMentions: 1 },
      },
    });
  } finally {
    await f.close();
  }
  const runtime = await daemon([]);
  try {
    const sending = runtime.send({
      jid: mediaGroup,
      caption: { text: '@all', mentionsEveryone: true },
    });
    assert.partialDeepStrictEqual(await sending.line(), { ready: true });
    sending.socket.write(blocks(photo));
    assert.partialDeepStrictEqual((await sending.answer()).data, {
      operation: { caption: '@all', mentionsEveryone: true },
    });
    const { content } = await runtime.until(({ sent }) => !!sent);
    assert.partialDeepStrictEqual(content!.imageMessage, {
      caption: '@all',
      contextInfo: { nonJidMentions: 1 },
    });
  } finally {
    await runtime.stop();
  }
});

test('a mention of everyone that is not exact, or in an edit, is refused', () => {
  for (const wrong of [
    () => all('Oi'),
    () => all('Oi @allan'),
    () => all('Oi @all', { mentionsEveryone: false }),
    () => all('Oi @all', { mentions: [] }),
    () =>
      parseCommand({
        command: 'send',
        jid: lid,
        key: 'mention-1',
        text: { text: 'Oi @all', mentionsEveryone: true },
      }),
    () =>
      parseCommand({
        command: 'edit',
        jid: group,
        key: 'edit-1',
        target: { id: 'mine', fromMe: true },
        text: { text: 'Oi @all', mentionsEveryone: true },
      }),
  ])
    assert.throws(wrong, code('INVALID_ARGUMENT'));
});
