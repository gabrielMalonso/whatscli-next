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
