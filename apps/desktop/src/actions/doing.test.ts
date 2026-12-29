import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { Act, ActionCommand } from '../bridge.ts';
import { pinKey, readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { readPage } from '../list/rows.ts';
import {
  Doing,
  Doings,
  deletable,
  editable,
  reactable,
  sameEmoji,
  starrable,
} from './doing.ts';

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

test('a mark can be undone once, under the same condition', async () => {
  const { doing, asked, answers } = setup();
  const done = { request: { attempt: 'sdk-returned' }, feedback: {} };
  let ended = 0;
  const mark = async (
    command: 'archive' | 'mark-read',
    unread: boolean | null,
  ) => {
    const marked = doing.mark(
      row({ unread }),
      command,
      true,
      true,
      () => ended++,
    );
    answers.at(-1)!.ok(done);
    await marked;
  };
  for (const command of ['archive', 'mark-read'] as const) {
    await mark(command, true);
    doing.undo()!();
    const [first, second] = asked.slice(-2) as Record<string, unknown>[];
    assert.deepEqual(second, { ...first, key: second!.key, value: false });
    assert.notEqual(second!.key, first!.key);
    answers.at(-1)!.ok(done);
    await settle();
    assert.match(doing.word()!, /desarquivada|não lida/);
    assert.equal(doing.undo(), null);
  }
  assert.equal(ended, 4);
  // The next change takes the place of what could be undone, also when nobody knows its end.
  await mark('archive', true);
  const next = doing.mark(row({ unread: true }), 'mark-read', true, true);
  assert.equal(doing.undo(), null);
  answers.at(-1)!.fail({ sent: 'unknown' });
  await next;
  doing.dismiss();
  // Nobody said whether it was read, so there is nothing to go back to.
  await mark('mark-read', null);
  assert.equal(doing.word(), 'Conversa marcada como lida');
  assert.equal(doing.undo(), null);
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
  const pin = (value: boolean) => doing.pin(row(), value, true, () => {});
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
  assert.equal(doing.full(), true);
  doing.closeFull();
  assert.equal(doing.full(), false);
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

test('only a recent own message is offered for everyone, and any with a bubble for the account', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const ago = (hours: number) => ({ timestamp: now / 1000 - hours * 3600 });
  const own = { fromMe: true, status: 3 };
  const can = (change: Record<string, unknown>, where = chat) =>
    deletable(message({ ...ago(1), ...change }), where, now);
  assert.deepEqual(can(own), {
    target: { id: 'm1', fromMe: true },
    everyone: true,
  });
  assert.equal(can({ ...own, ...ago(48) })?.everyone, true);
  assert.equal(can({ ...own, ...ago(49) })?.everyone, false);
  assert.equal(can({})?.everyone, false);
  // Nobody else would find it under the number of a chat that went on to a LID.
  const moved = { ...chat, jids: [lid, pn], movedOn: () => true };
  assert.deepEqual(can(own, moved), {
    target: { id: 'm1', fromMe: true },
    everyone: false,
  });
  assert.deepEqual(
    can({ jid: group, participant: lid }, { ...chat, jids: [group] })?.target,
    { id: 'm1', fromMe: false, participant: lid },
  );
  const byNumber = { jid: group, participant: pn };
  assert.equal(can(byNumber, { ...chat, jids: [group] }), null);
  for (const change of [
    { timestamp: null },
    { id: null },
    { stubType: 2 },
    { deletion: { source: 'revoke' } },
    { jid: lid },
    { contentType: 'reactionMessage' },
  ])
    assert.equal(can(change), null, JSON.stringify(change));
});

test('messages are deleted one at a time, each asked once, and marked until the end', async () => {
  const { doing, asked, answers } = setup();
  const some = ['a', 'b', 'c'].map((id) => {
    const one = message({ id, fromMe: true, status: 3, timestamp: 1 });
    return { message: one, target: { id, fromMe: true } };
  });
  let read = 0;
  const again = async () => {
    read++;
  };
  await doing.delete(some, 'everyone', false, again);
  assert.match(doing.problems()[0]!, /sem conexão/);
  assert.equal(asked.length, 0);
  doing.dismiss();

  const all = doing.delete(some, 'everyone', true, again);
  assert.equal(doing.changing().size, 3);
  // Asked for again meanwhile, it does not go twice.
  await doing.delete(some.slice(0, 1), 'me', true, again);
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], key: '' },
    {
      command: 'delete',
      key: '',
      jid: pn,
      target: { id: 'a', fromMe: true },
      for: 'everyone',
      waitAckMs: 5000,
    },
  );
  const next = async (count: number) => {
    while (asked.length < count) await new Promise(setImmediate);
  };
  answers[0]!.ok({ acceptance: 'server-ack' });
  await next(2);
  assert.deepEqual([doing.changing().size, doing.problems()], [2, []]);
  // A failure does not stop the others, and is not tried again.
  answers[1]!.fail({
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'too-old-to-delete',
  });
  await next(3);
  assert.match(doing.problems()[0]!, /^Não deu para apagar: passou de 2 dias/);
  answers[2]!.ok({ attempt: 'sdk-returned', acceptance: 'unknown' });
  await all;
  assert.match(doing.problems()[1]!, /^Sem confirmação ao apagar/);
  assert.deepEqual([doing.changing().size, asked.length, read], [0, 3, 3]);
  doing.dismiss();
  const unknown = doing.delete(some.slice(0, 1), 'me', true, again);
  answers.at(-1)!.fail({ sent: 'no', code: 'INVALID_ARGUMENT' });
  await unknown;
  assert.match(doing.problems()[0]!, /atualize o runtime/);
  doing.dismiss();

  // For the account alone it is the account's own devices that answer.
  for (const status of ['version-matched', 'response-received']) {
    const done = doing.delete(some.slice(0, 1), 'me', true, again);
    answers.at(-1)!.ok({ appStateResponse: { status } });
    await done;
    assert.ok(!('waitAckMs' in asked.at(-1)!));
    assert.equal(doing.problems().length, status === 'version-matched' ? 0 : 1);
    assert.equal(doing.word(), 'Mensagem apagada para mim');
  }
});

test('only a recent own text or caption that was not forwarded can be edited', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const own = { fromMe: true, status: 3, timestamp: now / 1000 - 15 * 60 };
  const can = (change: Record<string, unknown>, where = chat) =>
    editable(message({ ...own, ...change }), where, now);
  const photo = { contentType: 'imageMessage', media: {} };
  for (const change of [
    {},
    photo,
    { contentType: 'extendedTextMessage' },
    { contentType: 'videoMessage' },
  ])
    assert.deepEqual(can(change), { id: 'm1', fromMe: true });
  for (const change of [
    { fromMe: false },
    { timestamp: now / 1000 - 15 * 60 - 1 },
    { timestamp: null },
    { forwarded: true },
    { status: 0 },
    { ...photo, text: null },
    { ...photo, media: { viewOnce: true } },
    { contentType: 'documentMessage' },
    { deletion: { source: 'revoke' } },
    { jid: lid },
  ])
    assert.equal(can(change), null, JSON.stringify(change));
  const moved = { ...chat, jids: [lid, pn], movedOn: () => true };
  assert.equal(can({}, moved), null);
});

test('an edit is asked once, and what did not go is kept for the same text', async () => {
  const { doing, asked, answers } = setup();
  const one = message({ fromMe: true, status: 3, timestamp: 1 });
  const target = { id: 'm1', fromMe: true };
  let read = 0;
  const edit = (text: string, online = true) =>
    doing.edit(
      one,
      target,
      { text, typed: `${text}, Ana` },
      online,
      async () => {
        read++;
      },
    );
  await edit('Olá', false);
  assert.match(doing.problems()[0]!, /^Não deu para editar: sem conexão/);
  assert.deepEqual([asked.length, doing.unsaved(one)?.text], [0, 'Olá']);
  doing.dismiss();

  const first = edit('Olá');
  assert.equal(doing.changing().get(one.key), 'Editando…');
  // Neither another edit nor a deletion overtakes it.
  await edit('Outro');
  await doing.delete([{ message: one, target }], 'me', true, async () => {});
  assert.deepEqual(
    asked.map((command) => ({ ...command, key: '' })),
    [
      {
        command: 'edit',
        key: '',
        jid: pn,
        target,
        text: 'Olá',
        waitAckMs: 5000,
      },
    ],
  );
  answers[0]!.fail({
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'too-old-to-edit',
  });
  await first;
  assert.match(
    doing.problems()[0]!,
    /^Não deu para editar: já passaram 15.*“Olá, Ana”$/,
  );
  assert.deepEqual([doing.changing().size, read], [0, 1]);
  const draft = () => {
    const { text, uncertain } = doing.unsaved(one)!;
    return [text, uncertain];
  };
  assert.deepEqual(draft(), ['Olá', false]);
  // It was for the text that the message had.
  assert.equal(doing.unsaved({ ...one, text: 'Do celular' }), null);
  doing.dismiss();

  const unknown = edit('Olá');
  answers[1]!.ok({ acceptance: 'unknown' });
  await unknown;
  assert.match(doing.problems()[0]!, /^Sem confirmação ao editar/);
  // Never offered again: it may have gone.
  assert.deepEqual(draft(), [null, true]);
  doing.dismiss();
  const old = edit('Olá');
  answers[2]!.fail({ sent: 'no', code: 'INVALID_ARGUMENT' });
  await old;
  // The one before may still have gone.
  assert.deepEqual(draft(), ['Olá', true]);
  assert.match(doing.problems()[0]!, /atualize o runtime/);
  doing.dismiss();

  const good = edit('Olá');
  answers[3]!.ok({ acceptance: 'server-ack' });
  await good;
  assert.deepEqual([doing.problems(), doing.unsaved(one)], [[], null]);
});

test('closing is held while any account has messages to delete', async () => {
  const answers: ((data: unknown) => void)[] = [];
  const held: boolean[] = [];
  const doings = new Doings(
    () => new Promise((ok) => answers.push(ok)),
    (waiting) => held.push(waiting),
  );
  const one = {
    message: message({ fromMe: true, status: 3, timestamp: 1 }),
    target: { id: 'm1', fromMe: true },
  };
  const [first, second] = ['1', '2'].map((account) =>
    doings.of(account).delete([one], 'everyone', true, async () => {}),
  );
  answers[0]!({ acceptance: 'server-ack' });
  await first;
  assert.deepEqual(held, [true, true, true]);
  answers[1]!({ acceptance: 'server-ack' });
  await second;
  assert.equal(held.at(-1), false);
});

test('messages are starred one at a time, and only what the server has counts', async () => {
  const { doing, asked, answers } = setup();
  const some = ['a', 'b'].map((id) => {
    const one = message({ id });
    return { message: one, target: starrable(one, chat)! };
  });
  const again = async () => {};
  const all = doing.star(some, true, true, again);
  assert.deepEqual(
    [...doing.changing().values()],
    ['Favoritando…', 'Favoritando…'],
  );
  assert.deepEqual(
    { ...asked[0], key: '' },
    {
      command: 'star',
      key: '',
      jid: pn,
      target: { id: 'a', fromMe: false },
      value: true,
    },
  );
  answers[0]!.ok({ appStateResponse: { status: 'version-matched' } });
  while (asked.length < 2) await new Promise(setImmediate);
  answers[1]!.ok({ appStateResponse: { status: 'response-received' } });
  await all;
  assert.equal(doing.word(), 'Mensagem favoritada: 1');
  assert.match(doing.problems()[0]!, /^Sem confirmação ao favoritar/);
  assert.equal(doing.changing().size, 0);
  doing.dismiss();

  // Undone only where it was done, with a key of its own, and once.
  doing.undo()!();
  assert.deepEqual([doing.word(), doing.undo()], [null, null]);
  assert.deepEqual(
    asked.slice(2).map((command) => ({ ...command, key: '' })),
    [{ ...asked[0], key: '', value: false }],
  );
  assert.equal(new Set(asked.map(({ key }) => key)).size, 3);
  answers[2]!.ok({ appStateResponse: { status: 'version-matched' } });
  while (!doing.word()) await new Promise(setImmediate);
  assert.equal(doing.word(), 'Mensagem desfavoritada: 1');

  const old = doing.star(some.slice(0, 1), false, true, again);
  answers[3]!.fail({ sent: 'no', code: 'INVALID_ARGUMENT' });
  await old;
  assert.match(doing.problems()[0]!, /desfavoritar: atualize o runtime/);
  // Without its author by LID, the runtime would refuse it.
  const byNumber = message({ jid: group, participant: pn });
  assert.equal(starrable(byNumber, { ...chat, jids: [group] }), null);
});

test('a message is pinned for a time, and after the one that gives it its place', async () => {
  const { doing, asked, answers } = setup();
  const named = (id: string) => {
    const one = message({ id });
    return { message: one, target: reactable(one, chat)! };
  };
  const again = async () => {};
  const ok = { acceptance: 'server-ack' };
  const first = doing.pinMessage(named('a'), '7d', true, again);
  assert.deepEqual([...doing.changing().values()], ['Fixando…']);
  answers[0]!.ok(ok);
  await first;
  assert.deepEqual(
    { ...asked[0], key: '' },
    {
      command: 'pin-message',
      key: '',
      jid: pn,
      target: { id: 'a', fromMe: false },
      value: true,
      duration: '7d',
      waitAckMs: 5000,
    },
  );
  // Everyone would see it again, so it has no "Desfazer".
  assert.deepEqual([doing.word(), doing.undo()], ['Mensagem fixada', null]);

  const second = doing.pinMessage(
    named('b'),
    'forever',
    true,
    again,
    named('a'),
  );
  assert.equal(asked.length, 2);
  // Nothing else is done to the new one meanwhile.
  void doing.star([named('b')], true, true, again);
  assert.equal(asked.length, 2);
  assert.deepEqual(
    { ...asked[1], key: '' },
    {
      command: 'pin-message',
      key: '',
      jid: pn,
      target: { id: 'a', fromMe: false },
      value: false,
      waitAckMs: 5000,
    },
  );
  answers[1]!.ok(ok);
  while (asked.length < 3) await new Promise(setImmediate);
  assert.deepEqual(
    { ...asked[2], key: '' },
    {
      command: 'pin-message',
      key: '',
      jid: pn,
      target: { id: 'b', fromMe: false },
      value: true,
      duration: 'forever',
      waitAckMs: 5000,
    },
  );
  answers[2]!.ok(ok);
  await second;
  assert.equal(new Set(asked.map(({ key }) => key)).size, 3);

  // Without room, or when nobody knows whether there is, the other is not asked for.
  const third = doing.pinMessage(named('c'), '24h', true, again, named('b'));
  answers[3]!.ok({ acceptance: 'unknown' });
  await third;
  assert.equal(asked.length, 4);
  assert.match(doing.problems()[0]!, /^Sem confirmação ao desafixar/);
  doing.dismiss();
  const full = doing.pinMessage(named('c'), '24h', true, again);
  answers[4]!.fail({
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'too-many-pinned-messages',
  });
  await full;
  assert.match(doing.problems()[0]!, /já tem 4 mensagens fixadas/);
  doing.dismiss();

  // The one that left is not a secret when the other was refused.
  const lost = doing.pinMessage(named('c'), '24h', true, again, named('d'));
  // Meanwhile the one that leaves can give its place to no other.
  await doing.pinMessage(named('e'), '24h', true, again, named('d'));
  assert.match(doing.problems()[0]!, /ainda está a caminho/);
  doing.dismiss();
  assert.equal(asked.length, 6);
  answers[5]!.ok(ok);
  while (asked.length < 7) await new Promise(setImmediate);
  answers[6]!.fail({
    sent: 'no',
    code: 'PRECONDITION_FAILED',
    reason: 'not-pinnable',
  });
  await lost;
  assert.match(doing.problems()[0]!, /não pode ser fixada/);
  assert.match(doing.problems()[1]!, /mais antiga já foi desafixada/);
});

test('a pin that nobody confirmed is not offered again until the runtime tells', async () => {
  const { doing, answers } = setup();
  const one = message({ id: 'a' });
  const named = { message: one, target: reactable(one, chat)! };
  const again = async () => {};
  const unsure = () =>
    [true, false].map((value) => doing.isUnsurePin(one, value));
  const lost = doing.pinMessage(named, '7d', true, again);
  answers[0]!.fail({ sent: 'unknown', code: 'NOT_RUNNING' });
  await lost;
  assert.deepEqual(unsure(), [true, false]);
  const seen = new Set([pinKey(one)]);
  doing.pinsSeen([group], seen);
  doing.pinsSeen([pn], new Set());
  assert.deepEqual(unsure(), [true, false]);
  doing.pinsSeen([pn], seen);
  assert.deepEqual(unsure(), [false, false]);
  // It ended since.
  doing.pinsSeen([pn], new Set());
  assert.deepEqual(unsure(), [false, false]);

  const unpin = doing.pinMessage(named, null, true, again);
  answers[1]!.ok({ acceptance: 'unknown' });
  await unpin;
  assert.deepEqual(unsure(), [false, true]);
  doing.pinsSeen([pn], new Set());
  // What was refused was surely not done.
  const refused = doing.pinMessage(named, '7d', true, again);
  answers[2]!.fail({ sent: 'no', code: 'TIMEOUT' });
  await refused;
  assert.deepEqual(unsure(), [false, false]);
});
