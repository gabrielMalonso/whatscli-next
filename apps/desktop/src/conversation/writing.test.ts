import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act, ActionCommand, Call } from '../bridge.ts';
import { accountState } from '../account.fixture.ts';
import { readMessages } from './message.ts';
import type { Message } from './message.ts';
import { withOutgoing } from './outgoing.ts';
import { quotable, Writing, Writings } from './writing.ts';

const pn = '12025550101@s.whatsapp.net';
const lid = '900000001@lid';
const other = '12025550102@s.whatsapp.net';
const group = '120363000000001000@g.us';
const account = '12025550100';
const both = [lid, pn];

const message = (change: Record<string, unknown> = {}): Message =>
  readMessages(
    [
      {
        jid: pn,
        id: 'm1',
        fromMe: false,
        participant: null,
        timestamp: 1000,
        contentType: 'conversation',
        text: 'Que horas fecha?',
        ...change,
      },
    ],
    pn,
  )[0]!;

const noKey = () => undefined;

/** Every send waits until the test answers it. */
function setup() {
  const asked: Extract<ActionCommand, { command: 'send' }>[] = [];
  const answers: { ok(data: unknown): void; fail(error: unknown): void }[] = [];
  const act: Act = (_account, command) => {
    assert.equal(command.command, 'send');
    asked.push(command as (typeof asked)[number]);
    return new Promise((ok, fail) => answers.push({ ok, fail }));
  };
  const requests = new Map<string, unknown>();
  const call: Call = async (_account, command) =>
    command.command === 'request' ? (requests.get(command.key) ?? null) : null;
  /** What was refused goes again only when the test says that a moment passed. */
  let pass = () => {};
  const writing = new Writing(act, call, account, {
    now: () => 2_000_000,
    pause: () => new Promise((done) => (pass = done)),
  });
  const rest = async () => {
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  };
  const send = (jid = pn) =>
    writing.send(jid, (quoted) =>
      quotable(quoted, { account, jids: [pn], movedOn: () => false }),
    );
  const moment = async () => {
    pass();
    await rest();
  };
  return { writing, asked, answers, requests, rest, send, moment };
}
const returned = (messageId = 'n1') => ({
  attempt: 'sdk-returned',
  acceptance: 'unknown',
  messageId,
});
const states = (writing: Writing) => writing.outbox().map(({ state }) => state);

test('a text is sent once, to the chat it was written in, with a key of its own', async () => {
  const { writing, asked, answers, rest, send } = setup();
  writing.write(pn, '  Às 18h.\nAté lá!  ');
  assert.equal(send(), true);
  // The box is empty before anything is answered, so a second Enter has nothing to send.
  assert.equal(writing.draft(pn), null);
  assert.equal(send(), false);
  await rest();
  assert.equal(asked.length, 1);
  assert.deepEqual(
    { ...asked[0], key: '' },
    { command: 'send', key: '', jid: pn, text: 'Às 18h.\nAté lá!' },
  );
  assert.match(asked[0]!.key, /^whatscli-desktop-[0-9a-f-]{36}$/);
  assert.deepEqual(states(writing), ['sending']);
  answers[0]!.ok(returned());
  await rest();
  // The SDK's return is not WhatsApp's: the clock stays.
  assert.deepEqual(states(writing), ['sent']);
  const drawn = withOutgoing([], writing.outbox(), account, false, noKey);
  assert.equal(drawn[0]!.status, 1);
  // It goes only when the runtime lists it.
  writing.listed([pn], [message()], noKey);
  assert.equal(writing.outbox().length, 1);
  writing.listed([pn], [message({ id: 'n1', fromMe: true })], noKey);
  assert.equal(writing.outbox().length, 0);
  writing.write(pn, 'Outra');
  send();
  await rest();
  assert.notEqual(asked[1]!.key, asked[0]!.key);
});

test('an unknown end is never sent again, and later evidence settles it', async () => {
  for (const failure of [
    { code: 'TIMEOUT', sent: 'unknown' },
    { code: 'NOT_RUNNING', sent: 'unknown' },
    { code: 'LOCAL_STATE', sent: 'unknown' },
    // The window's own failure proves nothing either.
    new Error('ipc'),
    'ipc',
  ]) {
    const { writing, asked, answers, requests, rest, send } = setup();
    writing.write(pn, 'Oi');
    send();
    await rest();
    answers[0]!.fail(failure);
    await rest();
    assert.deepEqual(states(writing), ['uncertain']);
    assert.equal(writing.draft(pn), null);
    const [drawn] = withOutgoing([], writing.outbox(), account, false, noKey);
    assert.equal(drawn!.status, null);
    await writing.check();
    assert.deepEqual(states(writing), ['uncertain']);
    requests.set(asked[0]!.key, returned());
    await writing.check();
    assert.deepEqual(states(writing), ['sent']);
    assert.equal(writing.outbox()[0]!.messageId, 'n1');
    assert.equal(asked.length, 1);
  }
  // The runtime can also answer that it does not know.
  const { writing, asked, answers, requests, rest, send } = setup();
  writing.write(pn, 'Oi');
  send();
  await rest();
  answers[0]!.ok({ ...returned(), attempt: 'uncertain' });
  await rest();
  assert.deepEqual(states(writing), ['uncertain']);
  requests.set(asked[0]!.key, {
    ...returned(),
    attempt: 'uncertain',
    acceptance: 'server-ack',
  });
  await writing.check();
  assert.deepEqual(states(writing), ['accepted']);
  assert.equal(
    withOutgoing([], writing.outbox(), account, false, noKey)[0]!.status,
    2,
  );
});

test('a text that loses its answer while another is asked about is asked about too', async () => {
  const { writing, asked, answers, requests, rest, send } = setup();
  writing.write(pn, 'Oi');
  send();
  writing.write(other, 'Olá');
  send(other);
  await rest();
  let answer = (_record: unknown) => {};
  requests.set(asked[0]!.key, new Promise((resolve) => (answer = resolve)));
  answers[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await rest();
  requests.set(asked[1]!.key, { ...returned(), acceptance: 'server-ack' });
  answers[1]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await rest();
  answer(null);
  await rest();
  assert.deepEqual(states(writing), ['uncertain', 'accepted']);
  assert.equal(asked.length, 2);
});

test('a refusal gives the text back, before what was written meanwhile', async () => {
  const { writing, answers, rest, send } = setup();
  writing.write(pn, 'Primeira');
  send();
  await rest();
  writing.write(pn, 'segunda');
  answers[0]!.fail({
    code: 'PRECONDITION_FAILED',
    sent: 'no',
    reason: 'mapping-conflict',
  });
  await rest();
  assert.deepEqual(writing.outbox(), []);
  assert.equal(writing.draft(pn)!.text, 'Primeira\nsegunda');
  assert.equal(writing.draft(pn)!.refused, true);
  assert.match(writing.notice(pn)!, /^Não enviada: o número .* conflito/);
  writing.write(pn, 'Primeira');
  assert.equal(writing.draft(pn)!.refused, false);
  writing.write(pn, 'á'.repeat(40_000));
  assert.equal(send(), false);
  assert.match(writing.notice(pn)!, /longa demais/);
});

test('a text proven only later not to have left comes back to the box', async () => {
  const { writing, asked, answers, requests, rest, send } = setup();
  writing.write(pn, 'Bom dia');
  send();
  await rest();
  answers[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await rest();
  assert.deepEqual(states(writing), ['uncertain']);
  const { key } = asked[0]!;
  requests.set(key, { attempt: 'uncertain', notSent: 'something-new' });
  await writing.check();
  assert.deepEqual(states(writing), ['uncertain']);
  requests.set(key, { attempt: 'uncertain', notSent: 'connection-lost' });
  await writing.check();
  assert.deepEqual(writing.outbox(), []);
  assert.equal(writing.draft(pn)!.text, 'Bom dia');
  assert.equal(
    writing.notice(pn),
    'Não enviada: a conexão com o WhatsApp caiu.',
  );
  assert.equal(asked.length, 1);
});

test('several refused messages come back in the order they were written', async () => {
  const { writing, asked, answers, rest, send } = setup();
  for (const text of ['um', 'dois', 'três']) {
    writing.write(pn, text);
    send();
  }
  await rest();
  writing.write(pn, 'quatro');
  answers[0]!.fail({ sent: 'no', reason: 'mapping-conflict' });
  await rest();
  // The later ones do not leave without the first.
  assert.equal(asked.length, 1);
  assert.deepEqual(writing.outbox(), []);
  assert.equal(writing.draft(pn)!.text, 'um\ndois\ntrês\nquatro');
  assert.match(writing.notice(pn)!, /^Não enviadas: o número/);
  assert.equal(send(), true);
  await rest();
  assert.equal(asked.length, 2);
});

test('the text of a file that was given up comes back before what is written now', () => {
  const { writing, send } = setup();
  writing.write(pn, 'A ilha');
  send();
  const [gone] = writing.outbox();
  writing.write(pn, 'E o mapa');
  writing.takeBack([gone!]);
  assert.equal(writing.draft(pn)!.text, 'A ilha\nE o mapa');
});

test('messages of one chat leave in order, and a stuck chat holds no other', async () => {
  const { writing, asked, answers, rest, send } = setup();
  for (const text of ['um', 'dois']) {
    writing.write(pn, text);
    send();
  }
  writing.write(other, 'três');
  send(other);
  await rest();
  assert.deepEqual(
    asked.map(({ text }) => text),
    ['um', 'três'],
  );
  answers[0]!.fail({ code: 'TIMEOUT', sent: 'unknown' });
  await rest();
  assert.deepEqual(
    asked.map(({ text }) => text),
    ['um', 'três', 'dois'],
  );
});

test('an answer goes to the address that stores its message', async () => {
  const { writing, asked, rest } = setup();
  const inLid = message({ jid: lid });
  writing.settle(pn, both);
  writing.quote(pn, inLid);
  writing.write(pn, 'Às 18h');
  const chat = { account, jids: both, movedOn: () => false };
  assert.ok(writing.send(pn, (quoted) => quotable(quoted, chat)));
  await rest();
  assert.equal(asked[0]!.jid, lid);
  assert.deepEqual(asked[0]!.quote, { id: 'm1', fromMe: false });
  // The next text goes to the address the chat was opened with.
  writing.write(pn, 'Certo?');
  writing.send(pn, () => null);
  const [answer] = withOutgoing(
    [],
    writing.outbox(),
    account,
    false,
    noKey,
  ).slice(-1);
  assert.equal(answer!.quote?.participant, lid);
  assert.equal(writing.outbox()[1]!.jid, pn);
  // What can no longer be quoted is not sent without its quote.
  writing.quote(pn, inLid);
  writing.write(pn, 'Outra');
  assert.equal(
    writing.send(pn, () => null),
    false,
  );
  assert.match(writing.notice(pn)!, /não pode mais ser citada/);
  writing.quote(pn, null);
  assert.equal(writing.draft(pn)!.text, 'Outra');
});

test('only what the runtime can quote is offered', () => {
  const chat = { account, jids: [pn], movedOn: () => false };
  const own = `${account}@s.whatsapp.net`;
  const inGroup = { ...chat, jids: [group] };
  assert.deepEqual(quotable(message(), chat), { id: 'm1', fromMe: false });
  assert.deepEqual(quotable(message({ fromMe: true }), chat), {
    id: 'm1',
    fromMe: true,
  });
  assert.deepEqual(
    quotable(message({ jid: group, participant: lid }), inGroup),
    { id: 'm1', fromMe: false, participant: lid },
  );
  assert.ok(
    quotable(message({ jid: group, fromMe: true, participant: own }), inGroup),
  );
  for (const contentType of [
    'imageMessage',
    'audioMessage',
    'ptvMessage',
    'documentMessage',
    'stickerMessage',
    'contactsArrayMessage',
  ])
    assert.ok(quotable(message({ text: null, contentType }), chat));
  for (const [change, where] of [
    [{ jid: other }, chat],
    [{ id: null }, chat],
    [{ text: null }, chat],
    [{ text: null, contentType: 'locationMessage' }, chat],
    [{ contentType: 'pollCreationMessage' }, chat],
    [{ stubType: 2 }, chat],
    [{ deletion: { source: 'revoke' } }, chat],
    [{ editOf: { id: 'x' } }, chat],
    // The answer would go on to the LID, which does not have it.
    [{}, { ...chat, jids: both }],
    [{}, { ...chat, movedOn: () => true }],
    [{ fromMe: true }, { ...chat, jids: both }],
    [{ fromMe: true }, { ...chat, movedOn: () => true }],
    [{ jid: group }, inGroup],
  ] as const)
    assert.equal(
      quotable(message(change), where),
      null,
      JSON.stringify(change),
    );
});

test('an own message is quoted under any identity of the account, whatever it is', () => {
  const chat = { account, jids: [pn], movedOn: () => false };
  const own = `${account}@s.whatsapp.net`;
  const inLid = { ...chat, jids: both };
  const inGroup = { ...chat, jids: [group] };
  for (const [change, where, participant] of [
    [{}, chat, undefined],
    [{ jid: lid }, inLid, undefined],
    [{ jid: lid }, { ...chat, jids: [lid] }, undefined],
    [{ jid: group, participant: own }, inGroup, own],
    // The runtime takes the account only without the device that sent it.
    [
      { jid: group, participant: `${account}:39@s.whatsapp.net` },
      inGroup,
      undefined,
    ],
    [{ jid: group, participant: '900000000@lid' }, inGroup, undefined],
    [{ jid: group, participant: '900000000:7@lid' }, inGroup, undefined],
    [{ jid: group }, inGroup, undefined],
  ] as const)
    for (const contentType of [
      'conversation',
      'imageMessage',
      'audioMessage',
      'documentMessage',
      'stickerMessage',
      'contactMessage',
    ])
      assert.deepEqual(
        quotable(
          message({
            ...change,
            fromMe: true,
            contentType,
            text: contentType === 'conversation' ? 'Oi' : null,
          }),
          where,
        ),
        { id: 'm1', fromMe: true, ...(participant ? { participant } : {}) },
        JSON.stringify([change, contentType]),
      );
});

test('an older runtime that refuses to quote a photo is told, and the text stays', async () => {
  const { writing, answers, rest, send } = setup();
  for (const [text, reason] of [
    [null, /apagada, ou esta conta está com uma versão antiga/],
    ['Legenda', /não pode ser citada\. Cancele/],
  ] as const) {
    writing.quote(
      pn,
      message({ text, contentType: 'imageMessage', fromMe: true }),
    );
    writing.write(pn, 'Que linda');
    send();
    await rest();
    answers.at(-1)!.fail({ code: 'PRECONDITION_FAILED', sent: 'no' });
    await rest();
    assert.match(writing.notice(pn)!, reason);
    assert.equal(writing.draft(pn)!.text, 'Que linda');
    assert.ok(writing.draft(pn)!.quote);
  }
});

test('a draft never changes person when the two addresses separate', () => {
  // Written in the chat opened under the number, then found from the LID's row.
  const { writing } = setup();
  writing.settle(pn, both);
  writing.write(pn, 'É para o número');
  writing.settle(lid, both);
  assert.equal(writing.draft(lid)!.text, 'É para o número');
  writing.settle(lid, [lid]);
  assert.equal(writing.draft(lid), null);
  assert.match(writing.notice(lid)!, /O rascunho ficou na outra conversa/);
  assert.equal(writing.draft(pn)!.text, 'É para o número');
  // It may have been meant for either, so it says so where it stayed.
  writing.settle(pn, [pn]);
  assert.match(writing.notice(pn)!, /Confira o rascunho/);
  writing.dismiss(pn);
  writing.settle(pn, [pn]);
  assert.equal(writing.notice(pn), null);

  // The message it answers is on the other side.
  const answering = setup().writing;
  answering.settle(pn, both);
  answering.write(pn, 'Certo');
  answering.quote(pn, message({ jid: lid }));
  answering.settle(pn, [pn]);
  assert.equal(answering.draft(pn)!.quote, null);
  assert.equal(answering.draft(pn)!.text, 'Certo');
  assert.match(answering.notice(pn)!, /A resposta foi cancelada/);
});

test('a text refused after the two addresses separated is checked like any other', async () => {
  const { writing, answers, rest } = setup();
  const chat = { account, jids: both, movedOn: () => false };
  writing.settle(pn, both);
  writing.write(pn, 'Certo');
  writing.quote(pn, message({ jid: lid }));
  assert.ok(writing.send(pn, (quoted) => quotable(quoted, chat)));
  await rest();
  writing.settle(pn, [pn]);
  answers[0]!.fail({ sent: 'no', reason: 'mapping-conflict' });
  await rest();
  assert.equal(writing.draft(pn)!.text, 'Certo');
  assert.equal(writing.draft(pn)!.quote, null);
  assert.match(
    writing.notice(pn)!,
    /se separaram. A resposta foi cancelada.*Não enviada: o número/,
  );
});

test('what waited goes back to the box when the phone took the computer out', async () => {
  const asked: string[] = [];
  const act: Act = async (_, { key }) => {
    asked.push(key);
    return returned();
  };
  const writings = new Writings(act, async () => null);
  const state = (online: boolean, next: 'relink' | null) =>
    writings.receive({ type: 'state', ...accountState('1', { online, next }) });
  const writing = writings.of('1');
  const send = (text: string) => {
    writing.write(pn, text);
    writing.send(pn, () => null);
  };
  state(false, null);
  send('antes');
  state(false, 'relink');
  assert.equal(writing.draft(pn)!.text, 'antes');
  // Written while it was out, from the list of all accounts.
  send('durante');
  state(false, null);
  state(true, null);
  await new Promise((done) => setTimeout(done));
  assert.deepEqual(asked, []);
  assert.equal(writing.draft(pn)!.text, 'durante');
  send('depois');
  await new Promise((done) => setTimeout(done));
  assert.equal(asked.length, 1);
});

test('two accounts with the same contact share nothing', async () => {
  const asked: string[] = [];
  const act: Act = async (from) => {
    asked.push(from);
    return returned();
  };
  const writings = new Writings(act, async () => null);
  const [one, two] = [writings.of('1'), writings.of('2')];
  one.write(pn, 'da primeira');
  assert.equal(two.draft(pn), null);
  assert.equal(two.left([pn]), null);
  two.write(pn, 'da segunda');
  two.send(pn, () => null);
  await new Promise((done) => setTimeout(done));
  assert.deepEqual(asked, ['2']);
  assert.equal(one.draft(pn)!.text, 'da primeira');
  assert.equal(writings.of('1'), one);
});

test('texts written without a connection wait, and go in order when it comes back', async () => {
  const { writing, asked, answers, rest, send } = setup();
  writing.reach(false);
  for (const text of ['um', 'dois', 'três']) {
    writing.write(pn, text);
    assert.equal(send(), true);
  }
  await rest();
  assert.equal(asked.length, 0);
  assert.deepEqual(states(writing), ['waiting', 'waiting', 'waiting']);
  const [drawn] = withOutgoing([], writing.outbox(), account, false, noKey);
  assert.equal(drawn!.status, 1);
  writing.write(pn, 'quatro');
  writing.reach(true);
  for (const [index, text] of ['um', 'dois', 'três'].entries()) {
    await rest();
    assert.equal(asked.length, index + 1, 'one at a time');
    assert.equal(asked[index]!.text, text);
    answers[index]!.ok(returned(`n${index}`));
  }
  await rest();
  assert.deepEqual(states(writing), ['sent', 'sent', 'sent']);
  assert.equal(new Set(asked.map(({ key }) => key)).size, 3);
  assert.equal(writing.draft(pn)!.text, 'quatro', 'the box is not touched');
});

test('a text that a lost connection kept from leaving goes again by itself', async () => {
  const { writing, asked, answers, rest, send, moment } = setup();
  for (const text of ['um', 'dois']) {
    writing.write(pn, text);
    send();
  }
  await rest();
  // The runtime took nothing, so the key is still free.
  answers[0]!.fail({ sent: 'no', reason: 'connection-not-open' });
  await rest();
  assert.equal(asked.length, 1, 'not at once');
  assert.deepEqual(states(writing), ['waiting', 'waiting']);
  assert.equal(writing.notice(pn), null);
  await moment();
  assert.equal(asked[1]!.key, asked[0]!.key);
  // The record of this key says that nothing left, and it never sends again.
  answers[1]!.fail({ code: 'SEND_NOT_WRITTEN', sent: 'no' });
  await rest();
  writing.reach(false);
  await moment();
  assert.equal(asked.length, 2, 'only with a connection');
  writing.reach(true);
  await rest();
  assert.notEqual(asked[2]!.key, asked[0]!.key);
  answers[2]!.ok(returned());
  await rest();
  assert.deepEqual(
    asked.map(({ text }) => text),
    ['um', 'um', 'um', 'dois'],
  );
  for (const code of ['NOT_CONNECTED', 'NOT_RUNNING', 'TIMEOUT']) {
    answers.at(-1)!.fail({ code, sent: 'no' });
    await rest();
    assert.deepEqual(states(writing), ['sent', 'waiting'], code);
    await moment();
  }
});

test('one that loses its answer is asked about before any other goes', async () => {
  for (const [record, texts, ends] of [
    // Nobody knows: it stays so, and the ones behind it go.
    [
      { attempt: 'uncertain' },
      ['um', 'dois', 'três'],
      ['sent', 'uncertain', 'sending'],
    ],
    [null, ['um', 'dois', 'três'], ['sent', 'uncertain', 'sending']],
    [returned('n2'), ['um', 'dois', 'três'], ['sent', 'sent', 'sending']],
    // It did not leave: it goes again, still before them.
    [
      { attempt: 'uncertain', notSent: 'connection-lost' },
      ['um', 'dois', 'dois'],
      ['sent', 'sending', 'waiting'],
    ],
  ] as const) {
    const { writing, asked, answers, requests, rest, send, moment } = setup();
    for (const text of ['um', 'dois', 'três']) {
      writing.write(pn, text);
      send();
    }
    await rest();
    answers[0]!.ok(returned('n1'));
    await rest();
    const { key } = asked[1]!;
    requests.set(key, Promise.reject(new Error('NOT_CONNECTED')));
    answers[1]!.fail({ code: 'NOT_CONNECTED', sent: 'unknown' });
    writing.reach(false);
    await rest();
    assert.deepEqual(states(writing), ['sent', 'uncertain', 'waiting']);
    assert.equal(asked.length, 2, 'the runtime did not answer yet');
    requests.set(key, record);
    writing.reach(true);
    // Its account changed too, and that reads the same record.
    await writing.check();
    await rest();
    await moment();
    assert.deepEqual(
      asked.map(({ text }) => text),
      texts,
    );
    assert.deepEqual(states(writing), ends);
    assert.equal(new Set(asked.map((one) => one.key)).size, 3);
    assert.equal(writing.draft(pn), null);
  }
});

test('one that waits can be given up, and its text comes back before what is written now', async () => {
  const { writing, asked, answers, rest, send } = setup();
  writing.reach(false);
  for (const text of ['um', 'dois', 'três']) {
    writing.write(pn, text);
    send();
  }
  await rest();
  writing.write(pn, 'quatro');
  const [first, second] = writing.outbox();
  writing.giveUp(second!.key);
  assert.equal(writing.draft(pn)!.text, 'dois\nquatro');
  writing.giveUp(first!.key);
  assert.equal(writing.draft(pn)!.text, 'um\ndois\nquatro');
  writing.reach(true);
  await rest();
  assert.deepEqual(
    asked.map(({ text }) => text),
    ['três'],
  );
  // It is on its way now, so it can no longer be given up.
  writing.giveUp(writing.outbox()[0]!.key);
  assert.deepEqual(states(writing), ['sending']);
  answers[0]!.ok(returned());
  await rest();
  // With nothing left in the line, the next text begins another.
  assert.equal(send(), true);
  await rest();
  assert.equal(asked[1]!.text, 'um\ndois\nquatro');
});

test('a text that waited and is refused comes back with those behind it, before what is written now', async () => {
  const { writing, answers, rest, send } = setup();
  writing.reach(false);
  for (const text of ['um', 'dois']) {
    writing.write(pn, text);
    send();
  }
  writing.write(pn, 'três');
  writing.reach(true);
  await rest();
  answers[0]!.fail({ sent: 'no', reason: 'mapping-conflict' });
  await rest();
  assert.equal(writing.draft(pn)!.text, 'um\ndois\ntrês');
  assert.match(writing.notice(pn)!, /^Não enviadas: o número/);
  assert.deepEqual(writing.outbox(), []);
});

test('an account without a connection holds what it sends, and no other account', async () => {
  const asked: string[] = [];
  const act: Act = async (from) => {
    asked.push(from);
    return returned();
  };
  const writings = new Writings(act, async () => null);
  const tell = (id: string, status: 'connected' | 'offline', online = true) =>
    writings.receive({ type: 'state', account: id, status, online } as never);
  const send = (id: string) => {
    writings.of(id).write(pn, `da ${id}`);
    writings.of(id).send(pn, () => null);
  };
  const rest = () => new Promise((done) => setTimeout(done));
  // Known before the account has anything written.
  tell('1', 'offline');
  tell('2', 'connected');
  send('1');
  send('2');
  await rest();
  assert.deepEqual(asked, ['2']);
  // The runtime is back, but WhatsApp is not.
  tell('1', 'connected', false);
  await rest();
  assert.deepEqual(asked, ['2']);
  tell('1', 'connected');
  await rest();
  assert.deepEqual(asked, ['2', '1']);
  // One that leaves the app sends nothing later, not even when it is added again.
  tell('1', 'offline');
  send('1');
  writings.forget('1');
  tell('1', 'connected');
  await rest();
  assert.equal(asked.length, 2);
  assert.equal(writings.of('1').draft(pn)!.text, 'da 1');
});

test('one without an answer goes back to the box, and not again, once its account left the app', async () => {
  for (const asks of [false, true]) {
    const { writing, asked, answers, requests, rest, send, moment } = setup();
    for (const text of ['um', 'dois']) {
      writing.write(pn, text);
      send();
    }
    await rest();
    const { key } = asked[0]!;
    let answer = (_record: unknown) => {};
    requests.set(
      key,
      asks
        ? new Promise((resolve) => (answer = resolve))
        : Promise.reject(new Error('NOT_CONNECTED')),
    );
    answers[0]!.fail({ code: 'NOT_CONNECTED', sent: 'unknown' });
    await rest();
    writing.end();
    assert.deepEqual(states(writing), ['uncertain']);
    assert.equal(writing.draft(pn)!.text, 'dois');
    // Added again, it hears that the first did not leave.
    const record = { attempt: 'uncertain', notSent: 'connection-lost' };
    requests.set(key, record);
    writing.reach(true);
    send();
    await rest();
    answer(record);
    await moment();
    await writing.check();
    await rest();
    assert.deepEqual(
      asked.map(({ text }) => text),
      ['um', 'dois'],
    );
    assert.equal(writing.draft(pn)!.text, 'um');
    // The new line of the chat is still one.
    writing.write(pn, 'três');
    send();
    await rest();
    assert.equal(asked.length, 2);
    answers[1]!.ok(returned());
    await rest();
    assert.equal(asked[2]!.text, 'três');
  }
});

test('what is on its way is the newest, and what nobody knows stays at its time', async () => {
  const { writing, answers, rest, send } = setup();
  writing.write(pn, 'incerta');
  send();
  await rest();
  answers[0]!.fail({ sent: 'unknown' });
  await rest();
  writing.write(pn, 'nova');
  send();
  await rest();
  const at = (timestamp: number) =>
    message({ id: `t${timestamp}`, text: String(timestamp), timestamp });
  const texts = (messages: Message[], hasOlder = false) =>
    withOutgoing(messages, writing.outbox(), account, hasOlder, noKey).map(
      ({ text }) => text,
    );
  assert.deepEqual(texts([at(2100), at(1900)]), [
    'nova',
    '2100',
    'incerta',
    '1900',
  ]);
  // Its place is before what is loaded, so it waits for it.
  assert.deepEqual(texts([at(2100)], true), ['nova', '2100']);
  assert.deepEqual(texts([at(2100)]), ['nova', '2100', 'incerta']);
});

test('a mention goes with its text wherever the text goes, and leaves as an address', async () => {
  const { writing, asked, answers, rest, moment, send } = setup();
  const said = '@Ana Souza';
  const names = (jid = group) =>
    writing.draft(jid)?.mentions.map(({ at, jid }) => [at, jid]);
  writing.write(group, ` ${said} `, said.length + 2);
  writing.mention(group, { at: 1, said, jid: lid });
  writing.write(group, ` ${said} vem?`, said.length + 6);
  // An answer keeps them too.
  const quote = message({ jid: group, participant: other });
  writing.quote(group, quote);
  writing.quote(group, null);
  assert.deepEqual(names(), [[1, lid]]);

  send(group);
  await rest();
  const words = { text: '@900000001 vem?', mentions: [lid] };
  assert.deepEqual(asked[0]!.text, words);
  const [drawn] = withOutgoing([], writing.outbox(), account, false, noKey);
  assert.deepEqual([drawn!.text, drawn!.mentions], [words.text, [lid]]);
  // It waits for the connection, and is asked again whole.
  answers[0]!.fail({ code: 'NOT_CONNECTED', sent: 'no' });
  await rest();
  await moment();
  assert.deepEqual(asked[1]!.text, words);

  // Refused, it is back in the box, before what is there by now.
  writing.write(group, `E ${said}`, said.length + 2);
  writing.mention(group, { at: 2, said, jid: other });
  answers[1]!.fail({
    code: 'PRECONDITION_FAILED',
    reason: 'mentioned-not-in-group',
    sent: 'no',
  });
  await rest();
  assert.match(writing.notice(group)!, /não está mais no grupo/);
  assert.equal(writing.draft(group)!.text, `${said} vem?\nE ${said}`);
  assert.deepEqual(names(), [
    [0, lid],
    [said.length + 8, other],
  ]);
  // The first name is taken out, and the second person is still the second.
  writing.write(group, ` vem?\nE ${said}`, 0);
  send(group);
  await rest();
  assert.deepEqual(asked[2]!.text, {
    text: 'vem?\nE @12025550102',
    mentions: [other],
  });
});

test('the text of a link enters only an empty box, once the chat is there, and is not sent', () => {
  const { writing, asked } = setup();
  writing.settle(other, [other]);
  writing.offer(pn, ' Oi,\u202e tudo?\n');
  assert.equal(writing.draft(pn), null);
  writing.settle(pn, both);
  assert.equal(writing.draft(pn)?.text, 'Oi, tudo?');
  assert.equal(writing.notice(pn), null);
  // The chat that is open already.
  writing.offer(pn, 'Outra coisa');
  assert.equal(writing.draft(pn)?.text, 'Oi, tudo?');
  assert.match(writing.notice(pn)!, /já há um rascunho/);
  assert.equal(asked.length, 0);
});

test('a draft under the other address of the person also stays', () => {
  const { writing } = setup();
  writing.write(lid, 'Meu rascunho');
  writing.offer(pn, 'Texto do link');
  writing.settle(pn, both);
  assert.equal(writing.draft(pn)?.text, 'Meu rascunho');
  assert.match(writing.notice(pn)!, /já há um rascunho/);
});

test('the text of a link is forgotten when another chat opens instead', () => {
  const { writing } = setup();
  writing.offer(pn, 'Texto do link');
  writing.settle(other, [other]);
  writing.settle(pn, [pn]);
  assert.equal(writing.draft(other), null);
  assert.equal(writing.draft(pn), null);
});

test('that a draft may be for someone else is still said beside the text of a link', () => {
  const { writing } = setup();
  writing.settle(pn, both);
  writing.write(pn, 'Meu rascunho');
  writing.settle(other, [other]);
  writing.offer(pn, 'Texto do link');
  writing.settle(pn, [pn]);
  assert.match(writing.notice(pn)!, /Confira o rascunho.*já há um rascunho/);
});
