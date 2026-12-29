import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act, ActionCommand } from '../bridge.ts';
import { readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { readPage } from '../list/rows.ts';
import { Doing, reactable, sameEmoji } from './doing.ts';

const pn = '12025550101@s.whatsapp.net';
const lid = '900000001@lid';
const group = '120363000000001000@g.us';
const chat = { account: '12025550100', jids: [pn], movedOn: () => false };

const message = (change: Record<string, unknown> = {}): Message =>
  readMessages(
    [
      {
        jid: pn,
        id: 'm1',
        fromMe: false,
        contentType: 'conversation',
        text: 'Oi',
        ...change,
      },
    ],
    pn,
  )[0]!;

const row = (change: Record<string, unknown> = {}) =>
  readPage([
    {
      jid: pn,
      latestIncoming: { id: 'm9' },
      lastMessage: { id: 'm9', fromMe: false, contentType: 'conversation' },
      ...change,
    },
  ]).rows[0]!;

function setup() {
  const asked: ActionCommand[] = [];
  const answers: { ok(data: unknown): void; fail(error: unknown): void }[] = [];
  const act: Act = (_account, command) => {
    asked.push(command);
    return new Promise((ok, fail) => answers.push({ ok, fail }));
  };
  const doing = new Doing(act, '12025550100');
  let reads = 0;
  const reread = async () => {
    reads++;
  };
  const react = (emoji: string | null, online = true, to = message()) =>
    doing.react(to, reactable(to, chat)!, emoji, online, reread);
  return { doing, asked, answers, react, reads: () => reads };
}

test('a reaction is asked once and shows as pending until it was read again', async () => {
  const { doing, asked, answers, react, reads } = setup();
  const first = react('👍');
  assert.equal(doing.reacting().get(message().key), '👍');
  // A second one cannot overtake it.
  await react('😂');
  assert.match(doing.problems().at(-1)!, /ainda está a caminho/);
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], key: '' },
    {
      command: 'react',
      key: '',
      jid: pn,
      target: { id: 'm1', fromMe: false },
      emoji: '👍',
      waitAckMs: 5000,
    },
  );
  answers[0]!.ok({ acceptance: 'server-ack' });
  await first;
  assert.equal(reads(), 1);
  assert.equal(doing.reacting().size, 0);
  void react(null);
  const { key } = asked[1]!;
  assert.match(key, /^whatscli-desktop-[0-9a-f-]{36}$/);
  assert.notEqual(key, asked[0]!.key);
  assert.ok('remove' in asked[1]! && !('emoji' in asked[1]!));
});

test('what was refused and what nobody knows are told apart, and never repeated', async () => {
  for (const [failure, expected] of [
    [
      { sent: 'no', code: 'PRECONDITION_FAILED', reason: 'cross-domain-route' },
      /^Não deu para reagir: a conversa mudou de endereço/,
    ],
    [{ sent: 'no', code: 'NOVO' }, /^Não deu para reagir: o runtime recusou/],
    [{ sent: 'unknown', code: 'NOT_RUNNING' }, /^Sem confirmação/],
    [new Error('ipc'), /^Sem confirmação/],
  ] as const) {
    const { doing, asked, answers, react } = setup();
    const done = react('👍');
    answers[0]!.fail(failure);
    await done;
    assert.match(doing.problems().at(-1)!, expected);
    assert.equal(doing.word(), null);
    assert.equal(asked.length, 1);
    assert.equal(doing.reacting().size, 0);
  }
  // The SDK's return is not WhatsApp's.
  const { doing, asked, answers, react } = setup();
  const done = react('👍');
  answers[0]!.ok({ attempt: 'sdk-returned', acceptance: 'unknown' });
  await done;
  assert.match(doing.problems().at(-1)!, /^Sem confirmação/);
  await react('👍', false);
  assert.match(doing.problems().at(-1)!, /sem conexão/);
  assert.equal(asked.length, 1);
});

test('only what a reaction can reach is offered', () => {
  const inGroup = { ...chat, jids: [group] };
  assert.deepEqual(
    reactable(message({ jid: group, participant: lid }), inGroup),
    { id: 'm1', fromMe: false, participant: lid },
  );
  // The author of an own message is not named.
  const own = { jid: group, fromMe: true, participant: pn, status: 1 };
  assert.deepEqual(reactable(message(own), inGroup), {
    id: 'm1',
    fromMe: true,
  });
  // Unlike a quote, it needs no text.
  assert.ok(
    reactable(message({ contentType: 'audioMessage', text: null }), chat),
  );
  for (const [change, where] of [
    [{ id: null }, chat],
    [{ contentType: null }, chat],
    [{ contentType: 'pollUpdateMessage' }, chat],
    [{ stubType: 2 }, chat],
    [{ deletion: { source: 'revoke' } }, chat],
    [{ fromMe: true, status: 0 }, chat],
    [{ fromMe: true, status: 1 }, chat],
    [{ jid: group }, inGroup],
    [{ jid: lid }, chat],
    [{}, { ...chat, jids: [lid, pn] }],
    [{}, { ...chat, movedOn: () => true }],
  ] as const)
    assert.equal(
      reactable(message(change), where),
      null,
      JSON.stringify(change),
    );
  assert.ok(sameEmoji('❤️', '❤'));
  assert.ok(!sameEmoji('❤️', null));
  const reactions = [
    { emoji: '👍', fromMe: false },
    { emoji: '❤', fromMe: true },
  ];
  assert.equal(message({ reactions }).reaction, '❤');
});

test('a mark names the newest message its row showed, and is asked once', async () => {
  const { doing, asked, answers } = setup();
  const shown = row();
  const first = doing.mark(shown, 'archive', true, true);
  await doing.mark(shown, 'mark-read', true, true);
  assert.match(doing.problems().at(-1)!, /mudança anterior/);
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], key: '' },
    {
      command: 'archive',
      key: '',
      jid: pn,
      value: true,
      ifLatestIncoming: 'm9',
    },
  );
  answers[0]!.ok({ request: { attempt: 'sdk-returned' }, feedback: {} });
  await first;
  assert.equal(doing.word(), 'Conversa arquivada');
  // What was done does not take away what the owner has not closed.
  assert.match(doing.problems()[0]!, /mudança anterior/);
  doing.dismiss();
  assert.deepEqual(doing.problems(), []);
  const says = async (end: (answer: (typeof answers)[number]) => void) => {
    const done = doing.mark(shown, 'mark-read', false, true);
    end(answers.at(-1)!);
    await done;
    return doing.problems().at(-1)!;
  };
  assert.match(
    await says(({ fail }) =>
      fail({
        sent: 'no',
        code: 'PRECONDITION_FAILED',
        reason: 'newer-incoming',
      }),
    ),
    /^Não deu para marcar “.+” como não lida: chegou mensagem nova/,
  );
  assert.match(
    await says(({ fail }) => fail({ sent: 'unknown' })),
    /^Sem conf/,
  );
  assert.match(
    await says(({ ok }) => ok({ request: { attempt: 'uncertain' } })),
    /^Sem confirmação/,
  );
  assert.match(
    await says(({ ok }) =>
      ok({
        request: { attempt: 'sdk-returned' },
        feedback: { latestIncomingChanged: true },
      }),
    ),
    /mas chegou mensagem nova depois/,
  );
  // A chat with no incoming message says so. A runtime that did not say is not guessed for.
  void doing.mark(row({ latestIncoming: null }), 'archive', true, true);
  assert.equal(
    (asked.at(-1) as { ifLatestIncoming: string | null }).ifLatestIncoming,
    null,
  );
  const before = asked.length;
  assert.equal(row({ latestIncoming: undefined }).latestIncoming, undefined);
  await setup().doing.mark(row({ latestIncoming: {} }), 'archive', true, true);
  assert.equal(asked.length, before);
});

test('a chat is pinned once, unpinning can be undone, and a fourth is told apart', async () => {
  const { doing, asked, answers } = setup();
  const heard: boolean[] = [];
  const pin = (value: boolean) =>
    doing.pin(row(), value, true, (full) => heard.push(full));
  const matched = { appStateResponse: { status: 'version-matched' } };
  const first = pin(true);
  await pin(true);
  assert.match(doing.problems().at(-1)!, /mudança anterior/);
  doing.dismiss();
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], key: '' },
    { command: 'pin', key: '', jid: pn, value: true },
  );
  answers[0]!.ok(matched);
  await first;
  assert.deepEqual([doing.word(), doing.undo()], ['Conversa fixada', null]);

  const second = pin(false);
  answers[1]!.ok(matched);
  await second;
  assert.equal(doing.word(), 'Conversa desafixada');
  const undo = doing.undo()!;
  undo();
  assert.equal(doing.word(), null);
  assert.deepEqual(
    { ...asked[2], key: '' },
    { command: 'pin', key: '', jid: pn, value: true },
  );
  assert.equal(new Set(asked.map(({ key }) => key)).size, 3);
  // Full: the list says it in a window of its own.
  answers[2]!.fail({
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'too-many-pinned',
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(heard, [false, false, true]);
  assert.deepEqual(doing.problems(), []);

  const old = pin(true);
  answers[3]!.fail({ sent: 'no', code: 'INVALID_ARGUMENT' });
  await old;
  assert.match(
    doing.problems()[0]!,
    /^Não deu para fixar “.+”: atualize o runtime desta conta\.$/,
  );
  const unsure = pin(true);
  answers[4]!.ok({ appStateResponse: { status: 'other' } });
  await unsure;
  assert.match(doing.problems()[1]!, /^Sem confirmação ao fixar/);
});
