import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { Act, ActionCommand, BridgeEvent, Call } from '../bridge.ts';
import { readMessages } from './message.ts';
import type { Message } from './message.ts';
import { withOutgoing } from './outgoing.ts';
import { quotable, Writings } from './writing.ts';

/**
 * Random orders of writing, answering, sending, results, late evidence, connections that end and
 * come back, texts given up while they wait, and people whose two addresses join and separate. The seed is fixed, so a run repeats; a failure prints the
 * shortest sequence that breaks a rule. Try others with
 *
 *   SEQUENCE_SEED=7 SEQUENCE_RUNS=20000 node --test src/conversation/writing.sequences.test.ts
 */
const options = {
  seed: Number(process.env.SEQUENCE_SEED ?? 20261228),
  numRuns: Number(process.env.SEQUENCE_RUNS ?? 1000),
};

const pn = '12025550101@s.whatsapp.net';
const lid = '900000001@lid';
const other = '12025550102@s.whatsapp.net';
const both = [lid, pn];
const accounts = ['12025550100', '12025550199'] as const;

/** Which send of the account it is about, counted again from the first after the last. */
const index = fc.nat(4);
const pick = <T>(items: readonly T[], at: number): T | undefined =>
  items[at % items.length];
const step = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('open' as const),
      jid: fc.constantFrom(pn, lid, other),
    }),
  },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('write' as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('quote' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('unquote' as const) }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('send' as const) }) },
  // The connection ends or comes back, or a moment passes after a failure.
  { weight: 1, arbitrary: fc.record({ do: fc.constant('drop' as const) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('back' as const) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('moment' as const) }) },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant('give up' as const), index }),
  },
  // The runtime records that one without an answer never left.
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('fail' as const), index }),
  },
  // The runtime has it, whether or not its answer ever comes.
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('arrive' as const), index }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant('answer' as const),
      index,
      how: fc.constantFrom(
        'returned' as const,
        'refused' as const,
        // Not even recorded, for want of a connection, so its key can be asked for again.
        'unreached' as const,
        // Recorded, with the proof that nothing left.
        'unwritten' as const,
        'lost' as const,
      ),
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('change' as const) }) },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant('separate' as const) }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('join' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('switch' as const) }) },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** One send as the fictional runtime saw it. */
type Asked = {
  command: Extract<ActionCommand, { command: 'send' }>;
  id: string;
  at: number;
  answer:
    'pending' | 'returned' | 'refused' | 'unreached' | 'unwritten' | 'lost';
  /** After it lost its answer, its record says that nothing left. */
  failed: boolean;
  /** It left: the runtime lists it and has a record of its key. */
  arrived: boolean;
  reply(result: unknown): void;
  fail(error: unknown): void;
};
type Word = { text: string; jid: string; joined: boolean };

const received = (jid: string): Message =>
  readMessages(
    [
      {
        jid,
        id: `in-${jid}`,
        fromMe: false,
        timestamp: 1,
        contentType: 'conversation',
        text: 'Que horas fecha?',
      },
    ],
    jid,
  )[0]!;

const rest = async () => {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve();
};
const wordsOf = (
  said: string | { text: string } | null | undefined,
): string[] =>
  (typeof said === 'string' ? said : said?.text)?.match(/\S+/g) ?? [];

async function play(steps: readonly Step[], startsJoined: boolean) {
  const asked = new Map<string, Asked[]>(accounts.map((id) => [id, []]));
  let count = 0;
  const online = new Map<string, boolean>(accounts.map((id) => [id, true]));
  const act: Act = (account, command) =>
    new Promise((reply, fail) => {
      assert.ok(command.command === 'send');
      assert.ok(online.get(account), 'asked without a connection');
      asked.get(account)!.push({
        command,
        id: `id-${++count}`,
        at: Math.floor(Date.now() / 1000),
        answer: 'pending',
        arrived: false,
        failed: false,
        reply,
        fail,
      });
    });
  const record = ({ id }: Asked) => ({
    attempt: 'sdk-returned',
    acceptance: 'unknown',
    messageId: id,
  });
  const call: Call = async (account, command) => {
    assert.equal(command.command, 'request', 'it only reads records of sends');
    const { key } = command as { key: string };
    if (!online.get(account)) throw new Error('out of reach');
    const known = asked
      .get(account)!
      .findLast((item) => item.command.key === key);
    if (known?.failed)
      return { attempt: 'uncertain', notSent: 'connection-lost' };
    return known?.arrived ? record(known) : null;
  };
  const pauses: (() => void)[] = [];
  const moment = () => {
    for (const done of pauses.splice(0)) done();
  };
  const writings = new Writings(act, call, {
    pause: () => new Promise((done) => pauses.push(done)),
  });

  // Each account has its own screen, with one chat open.
  const screens = accounts.map((id) => ({
    id,
    writing: writings.of(id),
    jid: pn,
    /** What the runtime answers now, and what the screen last read of it. */
    joined: startsJoined,
    jids: [pn] as readonly string[],
    everJoined: startsJoined,
    words: [] as Word[],
    /** From which chat each key was sent. */
    from: new Map<string, string>(),
    /** What came back to the box after others had already gone: its order is a new one. */
    late: new Set<string>(),
  }));
  type Screen = (typeof screens)[number];
  let screen = screens[0]!;
  let words = 0;

  const listed = ({ id, jids }: Screen): Message[] => [
    ...readMessages(
      asked
        .get(id)!
        .filter(({ arrived, command }) => arrived && jids.includes(command.jid))
        .toReversed()
        .map((item) => ({
          jid: item.command.jid,
          id: item.id,
          fromMe: true,
          timestamp: item.at,
          contentType: 'conversation',
          text: item.command.text,
        })),
      pn,
    ),
    ...jids.map(received),
  ];
  const keyOf =
    ({ id }: Screen) =>
    (messageId: string) =>
      asked.get(id)!.find((item) => item.id === messageId)?.command.key;
  /** The screen reads the open chat again, as `useReading` does after a change. */
  const read = (at: Screen) => {
    at.jids = at.joined && at.jid !== other ? both : [at.jid];
    at.writing.settle(at.jid, at.jids);
    at.writing.listed(at.jids, listed(at), keyOf(at));
  };
  const change = async (at: Screen) => {
    writings.receive({ type: 'changed', account: at.id });
    await rest();
    read(at);
  };

  /** The connection of the account, as the bridge tells it. */
  const connect = async (at: Screen, open: boolean) => {
    online.set(at.id, open);
    const state = { account: at.id, status: 'connected', online: open };
    writings.receive({ type: 'state', ...state } as BridgeEvent);
    await rest();
  };

  const check = () => {
    for (const at of screens) {
      const sends = asked.get(at.id)!;
      const keys = sends
        .filter(({ answer }) => answer !== 'unreached')
        .map(({ command }) => command.key);
      assert.equal(new Set(keys).size, keys.length, 'a key was asked twice');
      const outbox = at.writing.outbox();
      // One that did not leave can have another key.
      for (const { key, from } of outbox) at.from.set(key, from);
      const drafts = [pn, lid, other].flatMap((jid) =>
        wordsOf(at.writing.left([jid])?.text),
      );
      const alive = sends.filter(
        ({ answer, failed, command }) =>
          ['pending', 'returned', 'lost'].includes(answer) &&
          // Until the app hears that it did not leave, it is one without an end.
          (!failed || outbox.some(({ key }) => key === command.key)),
      );
      const gone = alive.flatMap(({ command }) => wordsOf(command.text));
      const notAsked = outbox.filter(({ state }) => state === 'waiting');
      const waiting = notAsked.flatMap(({ text }) => wordsOf(text));
      for (const { key } of notAsked)
        assert.ok(!keys.includes(key), 'a key that was used would go again');
      // Every word is in one place: a box, the line, or a message that may have left.
      // Two places would be a message sent twice, and none a message lost.
      assert.deepEqual(
        [...drafts, ...waiting, ...gone].toSorted(),
        at.words.map(({ text }) => text).toSorted(),
        'a word was lost, repeated or changed account',
      );
      for (const { command, answer, arrived } of alive) {
        const shown = outbox.find(({ key }) => key === command.key);
        if (!arrived) assert.ok(shown, 'a message without an end disappeared');
        if (!shown) continue;
        const expected =
          answer === 'returned'
            ? ['sent']
            : answer === 'pending'
              ? ['sending']
              : // Its record can be there without having been read yet.
                arrived
                ? ['uncertain', 'sent']
                : ['uncertain'];
        assert.ok(expected.includes(shown.state), `${answer}: ${shown.state}`);
      }
      const pending = sends
        .filter(({ answer }) => answer === 'pending')
        .map(({ command }) => at.from.get(command.key));
      assert.equal(new Set(pending).size, pending.length, 'two at once');

      // The open chat draws each of its messages once.
      const page = listed(at);
      const drawn = withOutgoing(
        page,
        outbox.filter(({ jid }) => at.jids.includes(jid)),
        at.id,
        false,
        keyOf(at),
      ).flatMap((message) => (message.fromMe ? wordsOf(message.text) : []));
      const here = alive
        .filter(({ command }) => at.jids.includes(command.jid))
        .flatMap(({ command }) => wordsOf(command.text));
      assert.equal(new Set(drawn).size, drawn.length, 'a message shows twice');
      for (const word of here) assert.ok(drawn.includes(word), 'not shown');

      // The box shows the draft of an address of the chat, and an answer to a message of it.
      const draft = at.writing.draft(at.jid);
      if (draft) {
        const own = at.jids.map((jid) => at.writing.left([jid]));
        assert.ok(own.includes(draft), 'the draft of another chat');
        if (draft.quote)
          assert.ok(at.jids.includes(draft.quote.jid), 'answers another chat');
        if (at.jids.length === 1)
          assert.ok(!draft.joined, 'nobody said it may be for either address');
      }

      // The order of writing is the order of leaving. A person with two addresses has two
      // boxes, so only a chat with a single one can promise it.
      for (const jid of [pn, lid, other]) {
        if (at.everJoined && jid !== other) continue;
        const order = [
          ...alive
            .filter(({ command }) => command.jid === jid)
            .flatMap(({ command }) => wordsOf(command.text)),
          ...notAsked
            .filter((item) => item.jid === jid)
            .flatMap(({ text }) => wordsOf(text)),
          ...wordsOf(at.writing.left([jid])?.text),
        ]
          .filter((word) => !at.late.has(word))
          .map((word) => Number(word.slice(1)));
        assert.deepEqual(
          order,
          order.toSorted((a, b) => a - b),
          'a message overtook another',
        );
      }
      for (const { command } of sends)
        for (const text of wordsOf(command.text)) {
          const word = at.words.find((item) => item.text === text)!;
          const person = word.jid !== other && word.joined ? both : [word.jid];
          assert.ok(person.includes(command.jid), 'a text changed person');
          if (command.quote)
            assert.equal(command.quote.id, `in-${command.jid}`, 'whose quote');
        }
    }
  };

  const apply = async (action: Step) => {
    const at = screen;
    const { writing, jid } = at;
    if (action.do === 'open') {
      at.jid = action.jid;
      read(at);
    } else if (action.do === 'write') {
      const text = `w${++words}`;
      at.words.push({ text, jid, joined: at.joined || at.jids.length > 1 });
      const before = writing.draft(jid)?.text;
      writing.write(jid, before ? `${before} ${text}` : text);
    } else if (action.do === 'quote' || action.do === 'send') {
      const selectorOf = (message: Message) =>
        quotable(message, {
          account: at.id,
          jids: at.jids,
          movedOn: () => false,
        });
      if (action.do === 'quote') {
        // The interface offers only what can be quoted.
        const message = at.jids
          .map(received)
          .find((item) => selectorOf(item) !== null);
        if (message) writing.quote(jid, message);
        return;
      }
      const before = writing.draft(jid);
      const known = new Set(writing.outbox().map(({ key }) => key));
      const went = writing.send(jid, selectorOf);
      const added = writing.outbox().filter(({ key }) => !known.has(key));
      assert.equal(added.length, went ? 1 : 0);
      if (!went) assert.equal(writing.draft(jid), before, 'nothing changed');
      for (const item of added) {
        assert.equal(item.jid, before!.quote?.jid ?? jid, 'where it goes');
        at.from.set(item.key, jid);
      }
    } else if (action.do === 'unquote') writing.quote(jid, null);
    else if (action.do === 'drop') await connect(at, false);
    else if (action.do === 'back') await connect(at, true);
    else if (action.do === 'moment') moment();
    else if (action.do === 'give up') {
      const waiting = writing
        .outbox()
        .filter(({ state }) => state === 'waiting');
      const item = pick(waiting, action.index);
      if (!item) return;
      for (const word of wordsOf(item.text)) at.late.add(word);
      writing.giveUp(item.key);
    } else if (action.do === 'fail') {
      const item = pick(
        asked
          .get(at.id)!
          .filter(
            ({ answer, arrived, failed }) =>
              answer === 'lost' && !arrived && !failed,
          ),
        action.index,
      );
      if (!item) return;
      item.failed = true;
      for (const word of wordsOf(item.command.text)) at.late.add(word);
    } else if (action.do === 'arrive') {
      const item = pick(
        asked
          .get(at.id)!
          .filter(
            ({ arrived, failed, answer }) =>
              !arrived && !failed && ['pending', 'lost'].includes(answer),
          ),
        action.index,
      );
      if (item) item.arrived = true;
    } else if (action.do === 'answer') {
      const item = pick(
        asked.get(at.id)!.filter(({ answer }) => answer === 'pending'),
        action.index,
      );
      if (!item) return;
      if (action.how === 'lost') {
        item.answer = 'lost';
        item.fail({ code: 'TIMEOUT', sent: 'unknown' });
      } else if (action.how === 'refused' && !item.arrived) {
        item.answer = 'refused';
        item.fail({ sent: 'no', reason: 'mapping-conflict' });
      } else if (action.how === 'unreached' && !item.arrived) {
        item.answer = 'unreached';
        item.fail({ sent: 'no', reason: 'connection-not-open' });
      } else if (action.how === 'unwritten' && !item.arrived) {
        item.answer = 'unwritten';
        item.fail({ code: 'SEND_NOT_WRITTEN', sent: 'no' });
      } else {
        item.answer = 'returned';
        item.arrived = true;
        item.reply(record(item));
      }
    } else if (action.do === 'change') await change(at);
    else if (action.do === 'switch')
      screen = screens.find((item) => item !== at)!;
    else {
      at.joined = action.do === 'join';
      if (!at.joined) return;
      at.everJoined = true;
      for (const word of at.words) word.joined = true;
    }
  };

  for (const at of screens) read(at);
  for (const action of steps) {
    await apply(action);
    await rest();
    check();
  }

  // Everything gets an end: each send arrives, and each chat is read once more.
  for (const at of screens) {
    await connect(at, true);
    moment();
    await rest();
    for (
      let item;
      (item = asked.get(at.id)!.find((i) => i.answer === 'pending'));
    ) {
      item.answer = 'returned';
      item.arrived = true;
      item.reply(record(item));
      await rest();
    }
    for (const item of asked.get(at.id)!)
      if (item.answer === 'lost' && !item.failed) item.arrived = true;
    for (const jid of [pn, lid, other]) {
      at.jid = jid;
      await change(at);
      check();
    }
    assert.deepEqual(
      at.writing.outbox(),
      [],
      'a message listed is not waiting',
    );
  }
}

test('no order of events sends twice, loses a text or gives it to someone else', async () => {
  await fc.assert(
    fc.asyncProperty(
      // Without a size, most sequences would be too short to get anywhere.
      fc.array(step, { maxLength: 40, size: 'max' }),
      fc.boolean(),
      (steps, joined) => play(steps, joined),
    ),
    options,
  );
});
