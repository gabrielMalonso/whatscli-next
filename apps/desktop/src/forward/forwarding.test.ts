import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Doings } from '../actions/doing.ts';
import type { ActionCommand } from '../bridge.ts';
import { readMessages } from '../conversation/message.ts';
import { Forwardings, forwardable } from './forwarding.ts';

const account = '12025550100';
const pn = '12025550101@s.whatsapp.net';
const group = '120363000000001000@g.us';
const source = { jid: pn, id: 'm1', fromMe: false };
const chat = (index: number) => ({
  jid: `1202555020${index}@s.whatsapp.net`,
  title: `Pessoa ${index}`,
});

const of = (change: Record<string, unknown> = {}) =>
  forwardable(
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
      String(change.jid ?? pn),
    )[0]!,
  );

test('only what the runtime can send again is offered', () => {
  const photo = {
    contentType: 'imageMessage',
    text: null,
    media: { mimetype: 'image/jpeg', fileName: null, bytes: 9 },
  };
  assert.deepEqual(of(), source);
  assert.deepEqual(of({ contentType: 'extendedTextMessage' }), source);
  assert.deepEqual(of(photo), source);
  for (const contentType of [
    'stickerMessage',
    'lottieStickerMessage',
    'contactMessage',
    'pollCreationMessageV3',
    'locationMessage',
    null,
  ])
    assert.equal(of({ ...photo, contentType }), null, String(contentType));
  assert.equal(
    of({ ...photo, media: { ...photo.media, viewOnce: true } }),
    null,
  );
  assert.equal(of({ text: null }), null);
  assert.equal(
    of({ deletion: { status: 'deleted', source: 'revoke', observedAt: 1 } }),
    null,
  );
  assert.equal(of({ jid: '12025550101@newsletter' }), null);
});

test('an own message that did not leave is not offered, and a group says the author', () => {
  assert.equal(of({ fromMe: true, status: 0 }), null);
  assert.equal(of({ fromMe: true, status: 1 }), null);
  assert.deepEqual(of({ fromMe: true, status: 2 }), {
    ...source,
    fromMe: true,
  });
  assert.deepEqual(of({ jid: group, participant: pn }), {
    ...source,
    jid: group,
    participant: pn,
  });
  // A group never reports that it left.
  assert.deepEqual(
    of({ jid: group, fromMe: true, status: 1, participant: pn }),
    { ...source, jid: group, fromMe: true },
  );
});

function setup() {
  const asked: ActionCommand[] = [];
  const answers: { ok(data: unknown): void; fail(error: unknown): void }[] = [];
  const records = new Map<unknown, unknown>();
  const reads: unknown[] = [];
  const act = (number: string, command: ActionCommand) => {
    assert.equal(number, account);
    asked.push(command);
    return new Promise<unknown>((ok, fail) => answers.push({ ok, fail }));
  };
  const doings = new Doings(act);
  const forwardings = new Forwardings(
    act,
    async (_account, command) => {
      reads.push(command);
      return records.get('key' in command && command.key) ?? null;
    },
    doings,
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    asked,
    records,
    reads,
    settle,
    doing: doings.of(account),
    forwarding: forwardings.of(account),
    changed: async () => {
      forwardings.receive({ type: 'changed', account });
      await settle();
    },
    answer: async (data: unknown) => {
      await settle();
      answers.shift()!.ok(data);
      await settle();
    },
    fail: async (error: unknown) => {
      await settle();
      answers.shift()!.fail(error);
      await settle();
    },
  };
}
const sent = { attempt: 'sdk-returned', acceptance: 'server-ack' };

test('each chat gets its own action, in order, and its text only after the message', async () => {
  const { asked, answer, doing, forwarding } = setup();
  forwarding.send(source, [chat(1), chat(2)], ' Veja ');
  assert.equal(doing.word(), 'Encaminhando…');
  for (let count = 1; count <= 4; count++) {
    await answer(sent);
    assert.equal(asked.length, Math.min(count + 1, 4));
  }
  assert.deepEqual(
    asked.map(({ key: _, ...rest }) => rest),
    [
      { command: 'forward', jid: chat(1).jid, source },
      { command: 'send', jid: chat(1).jid, text: 'Veja' },
      { command: 'forward', jid: chat(2).jid, source },
      { command: 'send', jid: chat(2).jid, text: 'Veja' },
    ],
  );
  assert.equal(new Set(asked.map(({ key }) => key)).size, 4);
  assert.equal(doing.word(), 'Encaminhada para Pessoa 1, Pessoa 2');
  assert.deepEqual(doing.problems(), []);
});

test('never more than five chats, and two forwards at once keep their order', async () => {
  const { asked, answer, forwarding } = setup();
  forwarding.send(source, [1, 2, 3, 4, 5, 6].map(chat), '');
  forwarding.send({ ...source, id: 'm2' }, [chat(1)], '');
  for (let count = 0; count < 6; count++) await answer(sent);
  assert.deepEqual(
    asked.map((command) => 'source' in command && command.source.id),
    ['m1', 'm1', 'm1', 'm1', 'm1', 'm2'],
  );
});

test('a refusal says why, keeps what was written, and the other chats still get theirs', async () => {
  const { asked, answer, fail, doing, forwarding } = setup();
  forwarding.send(source, [chat(1), chat(2)], 'Veja');
  await fail({ sent: 'no', code: 'FORWARD_OUTDATED' });
  assert.deepEqual(doing.problems(), [
    'Não encaminhada para “Pessoa 1”: atualize o runtime desta conta para encaminhar. O que você escreveu não foi enviado: “Veja”',
  ]);
  await answer(sent);
  await fail({ sent: 'no', code: 'NOT_CONNECTED' });
  assert.equal(asked.length, 3);
  assert.equal(
    doing.problems()[1],
    'Encaminhada para “Pessoa 2”, mas o que você escreveu não foi: esta conta não está conectada. “Veja”',
  );
  assert.equal(doing.word(), null);
});

test('a file that did not go up was not sent', async () => {
  const { answer, doing, forwarding } = setup();
  forwarding.send(source, [chat(1)], '');
  await answer({ attempt: 'uncertain', notSent: 'upload-failed' });
  assert.deepEqual(doing.problems(), [
    'Não encaminhada para “Pessoa 1”: o arquivo não subiu para o WhatsApp.',
  ]);
});

test('without an answer it is asked what came of it, and nothing is sent again', async () => {
  const { asked, reads, records, changed, fail, doing, forwarding } = setup();
  forwarding.send(source, [chat(1)], 'Veja');
  await fail({ code: 'TIMEOUT', sent: 'unknown' });
  const unconfirmed = [
    'Sem confirmação ao encaminhar para “Pessoa 1”. Confira no celular. O que você escreveu não foi enviado: “Veja”',
  ];
  assert.deepEqual(doing.problems(), unconfirmed);
  const { key } = asked[0]!;
  assert.deepEqual(reads, [{ command: 'request', key }]);
  await changed();
  assert.deepEqual(doing.problems(), unconfirmed);

  records.set(key, sent);
  await changed();
  assert.deepEqual(doing.problems(), [
    'Encaminhada para “Pessoa 1”. O que você escreveu não foi enviado: “Veja”',
  ]);
  // Known now: nothing more to ask.
  await changed();
  assert.equal(reads.length, 3);
  assert.equal(asked.length, 1);
});
