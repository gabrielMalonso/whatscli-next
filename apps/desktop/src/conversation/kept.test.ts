import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act, Call } from '../bridge.ts';
import { everyone } from '../list/text.ts';
import type { Keep } from './kept.ts';
import { readMessages } from './message.ts';
import type { Message } from './message.ts';
import { Writing } from './writing.ts';

const pn = '12025550101@s.whatsapp.net';
const lid = '900000001@lid';
const other = '12025550102@s.whatsapp.net';
const group = '120363000000001000@g.us';
const account = '12025550100';
const start = 2_000_000;

/** A computer, whose file outlives the app, and the runtime, which goes on without it. */
function computer() {
  let file = 'null';
  const steps: string[] = [];
  /** All that the file ever had: the app can end after any of them. */
  const files: string[] = [];
  const records = new Map<string, unknown>();
  let runtime: 'answers' | 'silent' | 'gone' = 'answers';
  const calls = { act: 0 };
  const keep: Keep = async (_account, kept, now) => {
    file = JSON.stringify(kept);
    files.push(file);
    if (now) steps.push('kept');
  };
  const act: Act = async (_account, command) => {
    calls.act++;
    steps.push('asked');
    if (runtime === 'silent') return new Promise(() => {});
    assert.ok('key' in command);
    const record = { attempt: 'sdk-returned', acceptance: 'server-ack' };
    records.set(command.key!, record);
    return record;
  };
  const call: Call = async (_account, command) => {
    if (runtime === 'gone') throw { code: 'NOT_RUNNING' };
    return command.command === 'request'
      ? (records.get(command.key) ?? null)
      : null;
  };
  return {
    steps,
    files,
    records,
    calls,
    read: () => file,
    change: (text: string) => void (file = text),
    be: (what: typeof runtime) => void (runtime = what),
    /** The app opens, some seconds later, with what the file has. */
    async open({ online = true, later = 0 } = {}) {
      const now = () => start + later * 1000;
      const options = {
        now,
        online,
        keep,
        pause: () => new Promise<void>(() => {}),
      };
      const writing = new Writing(act, call, account, options);
      writing.restore(JSON.parse(file));
      await rest();
      return writing;
    },
  };
}
const rest = () => new Promise((done) => setTimeout(done));
const question = (change: object = {}): Message =>
  readMessages(
    [
      {
        jid: pn,
        id: 'm1',
        fromMe: false,
        timestamp: 1000,
        contentType: 'conversation',
        text: 'Que horas fecha?',
        ...change,
      },
    ],
    pn,
  )[0]!;

test('what is in each box is there again when the app opens, with what it answers', async () => {
  const pc = computer();
  const before = await pc.open();
  const quote = question({ mentions: [lid] });
  before.quote(pn, quote);
  before.write(pn, 'Às 18h');
  before.write(other, 'Oi');
  await rest();
  const after = await pc.open();
  assert.deepEqual(after.draft(pn), {
    text: 'Às 18h',
    mentions: [],
    quote,
    joined: false,
    refused: false,
  });
  assert.equal(after.draft(other)!.text, 'Oi');
  // The box of the other address of the person finds it too.
  after.settle(lid, [lid, pn]);
  assert.equal(after.draft(lid)!.text, 'Às 18h');
  assert.equal(pc.calls.act, 0);
});

test('what was sent or taken out of its box is not kept', async () => {
  const pc = computer();
  const writing = await pc.open();
  writing.write(other, 'Apagado');
  writing.write(other, '');
  writing.write(pn, 'Enviado');
  writing.send(pn, () => null);
  await rest();
  assert.equal(pc.calls.act, 1);
  assert.equal(pc.read(), 'null');
});

test('a text that waited for the connection is back in its box, before the newer, and does not leave', async () => {
  const pc = computer();
  const before = await pc.open({ online: false });
  for (const text of ['um', 'dois']) {
    before.write(pn, text);
    before.send(pn, () => null);
  }
  before.write(pn, 'três');
  await rest();
  const after = await pc.open();
  assert.equal(after.draft(pn)!.text, 'um\ndois\ntrês');
  assert.deepEqual(after.outbox(), []);
  assert.equal(pc.calls.act, 0);
});

test('a text that was on its way comes back to its box only with the proof that it did not leave', async () => {
  for (const [record, box, state] of [
    [null, undefined, 'uncertain'],
    [{ attempt: 'uncertain' }, undefined, 'uncertain'],
    [{ attempt: 'sdk-returned', messageId: 'A' }, undefined, 'sent'],
    [{ attempt: 'uncertain', notSent: 'connection-lost' }, 'Oi', undefined],
  ] as const) {
    const pc = computer();
    const before = await pc.open();
    pc.be('silent');
    before.write(pn, 'Oi');
    before.send(pn, () => null);
    await rest();
    // On the disk before it was asked for, or a crash would forget that it can have left.
    assert.deepEqual(pc.steps, ['kept', 'asked']);
    const { key } = before.outbox()[0]!;
    // The app opens before the runtime answers.
    pc.be('gone');
    const after = await pc.open();
    assert.equal(after.draft(pn), null);
    assert.deepEqual(
      after.outbox().map(({ state }) => state),
      ['uncertain'],
    );
    pc.records.set(key, record);
    pc.be('answers');
    await after.check();
    assert.equal(after.draft(pn)?.text, box);
    assert.equal(after.outbox()[0]?.state, state);
    assert.equal(pc.calls.act, 1);
  }
});

test('one that nobody can confirm is there again for a day', async () => {
  const pc = computer();
  const before = await pc.open();
  pc.be('silent');
  before.write(pn, 'Oi');
  before.send(pn, () => null);
  await rest();
  const hour = 60 * 60;
  for (const [later, left] of [
    [23 * hour, 1],
    [25 * hour, 1],
    [26 * hour, 0],
  ] as const) {
    const after = await pc.open({ later });
    assert.equal(after.outbox().length, left);
  }
});

test('a file changed by hand gives only what can be of the account', async () => {
  const pc = computer();
  for (const wrong of [
    '3',
    '[]',
    '{"drafts":{},"sending":"x"}',
    '{"drafts":[null,[],{}],"sending":[{}]}',
  ]) {
    pc.change(wrong);
    const writing = await pc.open();
    assert.deepEqual([writing.left([pn]), writing.outbox()], [null, []]);
  }
  pc.change(
    JSON.stringify({
      drafts: [
        { jid: 'status@broadcast', text: 'x' },
        { jid: other, text: 5, quote: { id: 'm1' } },
        { jid: pn, text: 'Oi', quote: { jid: pn }, later: true },
      ],
      sending: [{ key: 'k', jid: pn, text: 'sem conversa' }],
    }),
  );
  const writing = await pc.open();
  assert.equal(writing.left([other]), null);
  assert.deepEqual(writing.draft(pn), {
    text: 'Oi',
    mentions: [],
    quote: null,
    joined: false,
    refused: false,
  });
  assert.deepEqual(writing.outbox(), []);
});

/** Two of one name, so that only the place tells them apart. */
const ana = { at: 3, said: '@Ana', jid: lid };
const otherAna = { at: 10, said: '@Ana', jid: other };
const both = { text: 'Oi @Ana e @Ana', mentions: [ana, otherAna] };
const put = (writing: Writing, { text, mentions } = both) => {
  writing.write(group, text);
  for (const mention of mentions) writing.mention(group, mention);
};

test('who was mentioned is mentioned after the app opens again, also in texts that are joined', async () => {
  const pc = computer();
  const before = await pc.open({ online: false });
  put(before);
  before.send(group, () => null);
  put(before, { text: '  @Ana?', mentions: [{ ...otherAna, at: 2 }] });
  before.send(group, () => null);
  put(before);
  await rest();
  const after = await pc.open();
  const { text, mentions } = after.draft(group)!;
  assert.equal(text, 'Oi @Ana e @Ana\n@Ana?\nOi @Ana e @Ana');
  assert.deepEqual(mentions, [
    ana,
    otherAna,
    { ...otherAna, at: 15 },
    { ...ana, at: 24 },
    { ...otherAna, at: 31 },
  ]);
});

test('a name that was chosen is never kept without its mention', async () => {
  const pc = computer();
  const writing = await pc.open();
  writing.write(group, 'Oi @a');
  await rest();
  // As the list does it: the box hears of the name first.
  writing.write(group, 'Oi @Ana ');
  writing.mention(group, ana);
  await rest();
  const kept = pc.files.map((file) => JSON.parse(file)?.drafts[0]);
  assert.deepEqual(
    kept.map(({ text, mentions }) => ({ text, mentions })),
    [
      { text: 'Oi @a', mentions: [] },
      { text: 'Oi @Ana ', mentions: [ana] },
    ],
  );
});

test('one that is not confirmed still says who it mentions, and comes back with them', async () => {
  const pc = computer();
  const before = await pc.open();
  pc.be('silent');
  put(before);
  before.send(group, () => null);
  await rest();
  const { key } = before.outbox()[0]!;
  pc.be('gone');
  const after = await pc.open();
  const [item] = after.outbox();
  assert.equal(item!.state, 'uncertain');
  assert.deepEqual(item!.mentions, both.mentions);
  pc.records.set(key, { attempt: 'uncertain', notSent: 'connection-lost' });
  pc.be('answers');
  await after.check();
  assert.deepEqual(after.draft(group)!.mentions, both.mentions);
});

test('everyone is mentioned after the app opens again', async () => {
  const pc = computer();
  const mentions = [{ at: 3, said: '@todos', jid: everyone }];
  put(await pc.open(), { text: 'Oi @todos', mentions });
  await rest();
  assert.deepEqual((await pc.open()).draft(group)!.mentions, mentions);
});

test('a mention that is not whole in the file is plain text, and the text stays', async () => {
  const pc = computer();
  const read = async (mentions: unknown, jid = group) => {
    const { text } = both;
    const sent = { key: 'k', jid, from: jid, text, mentions };
    pc.change(
      JSON.stringify({ drafts: [{ jid, text, mentions }], sending: [sent] }),
    );
    pc.be('gone');
    const writing = await pc.open();
    const [draft, item] = [writing.draft(jid)!, writing.outbox()[0]!];
    assert.deepEqual([draft.text, item.text], [text, text]);
    assert.deepEqual(item.mentions, draft.mentions);
    return draft.mentions;
  };
  // As the version before mentions wrote it.
  assert.deepEqual(await read(undefined), []);
  for (const wrong of ['x', 3, {}, null, [null, 'x', [], {}]])
    assert.deepEqual(await read(wrong), []);
  for (const change of [
    { at: 3.5 },
    { at: -11 },
    { at: '3' },
    { at: 4 },
    { at: 300 },
    { said: '' },
    { said: '@' },
    { said: 'Ana', at: 4 },
    { said: '@An' },
    { said: '@Bia' },
    { jid: group },
    { jid: 'status@broadcast' },
    { jid: '@lid' },
    { jid: '12025550102:3@s.whatsapp.net' },
    { jid: null },
    // Over the other one.
    { said: '@Ana e @Ana' },
  ])
    // The one beside it still counts.
    assert.deepEqual(await read([otherAna, { ...ana, ...change }]), [otherAna]);
  // A name never stands for everyone.
  assert.deepEqual(await read([{ ...ana, jid: everyone }]), []);
  // Not in a chat of two.
  assert.deepEqual(await read(both.mentions, pn), []);
  assert.deepEqual(await read(both.mentions), both.mentions);
});
