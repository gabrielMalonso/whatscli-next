import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Accounts } from '../accounts.ts';
import type { Call, PreferenceValues, ReadCommand } from '../bridge.ts';
import { Everyone } from '../conversation/people.ts';
import { Agents, missing } from './agents.ts';

const account = '12025550100';
const ana = '12025550101@s.whatsapp.net';
const anaToo = '900000001@lid';
const bia = '12025550102@s.whatsapp.net';
const minute = 60_000;

type Event = {
  sequence: number;
  at: number;
  kind: string;
  data: Record<string, unknown>;
};
const settle = async () => {
  for (let turn = 0; turn < 400; turn++) await Promise.resolve();
};

/** One account whose runtime answers from what the test puts in `world`. */
function setup({ old = false } = {}) {
  const world = {
    events: [] as Event[],
    requests: new Map<string, unknown>(),
    chats: [] as unknown[],
    messages: new Map<string, unknown[]>(),
    joined: [] as string[],
    asked: [] as ReadCommand[],
  };
  const call: Call = async (_account, command) => {
    world.asked.push(command);
    await Promise.resolve();
    switch (command.command) {
      case 'status':
        return { accountJid: `${account}@s.whatsapp.net` };
      case 'chats':
        return world.chats;
      case 'messages':
        return world.messages.get(command.jid) ?? [];
      case 'request':
        return world.requests.get(command.key) ?? null;
      case 'contact':
        return { phone: null, mapping: { status: 'unknown' }, contacts: [] };
      case 'chat':
        return {
          name: 'Ana Pipoca',
          ...(world.joined.includes(command.jid) && {
            joined: { jid: command.jid, jids: world.joined },
          }),
        };
      case 'events': {
        const rows = world.events.filter(
          ({ sequence, kind }) =>
            sequence > command.after && (old || kind === command.kind),
        );
        return command.tail ? rows.slice(-command.tail) : rows.slice(0, 100);
      }
      default:
        throw new Error(command.command);
    }
  };
  const accounts = new Accounts(call);
  const everyone = new Everyone(call);
  const agents = new Agents(call, everyone, accounts);
  const state = {
    account,
    name: 'Livraria Exemplo',
    host: null,
    status: 'connected' as const,
    online: true,
    reason: null,
    command: null,
    next: null,
    keepRunning: false,
    outside: false,
    addedHere: false,
  };
  const receive = (event: Parameters<Accounts['receive']>[0]) => {
    accounts.receive(event);
    everyone.receive(event);
    agents.receive(event);
  };
  let sequence = 0;
  return {
    world,
    call,
    agents,
    accounts,
    open: () =>
      receive({ type: 'accounts', accounts: [state], muted: [], snoozed: [] }),
    change: () => receive({ type: 'changed', account }),
    log(kind: string, at: number, data: Record<string, unknown>) {
      world.events.push({ sequence: ++sequence, at, kind, data });
    },
    /** An agent does something, and the runtime keeps what became of it. */
    act(
      jid: string,
      ago: number,
      record: Record<string, unknown> = {},
      kind = 'send',
    ): string {
      const at = Date.now() - ago;
      const key = `agente-${sequence + 1}`;
      const messageId = `m-${key}`;
      this.log('operation-attempt', at, { key, kind, jid, messageId });
      world.requests.set(key, {
        key,
        operation: { kind, jid, text: 'Oi!' },
        messageId,
        attempt: 'sdk-returned',
        acceptance: 'server-ack',
        delivery: 'unknown',
        read: 'unknown',
        errorObserved: false,
        ...record,
      });
      if (record.acceptance === undefined)
        this.log('server-ack', at, { key: { id: messageId, fromMe: true } });
      return messageId;
    },
    /** The person of a chat wrote last, and it is not read. */
    unread(jid: string, before: string, phone: string | null = null) {
      world.chats = [
        {
          jid,
          unread: true,
          lastMessage: {
            id: 'nova',
            fromMe: false,
            contentType: 'conversation',
            timestamp: Date.now() / 1000,
          },
          activity: { timestamp: Date.now() / 1000 },
          contact: { phone, mapping: 'known', labels: [] },
        },
      ];
      world.messages.set(jid, [
        { jid, id: 'nova', fromMe: false, contentType: 'conversation' },
        { jid, id: before, fromMe: true, contentType: 'conversation' },
      ]);
    },
    asked: (command: string) =>
      world.asked.filter((one) => one.command === command).length,
  };
}
const why = (agents: Agents) => [...agents.needs().values()].flat();
const lost = {
  attempt: 'uncertain',
  acceptance: 'unknown',
  errorObserved: true,
};

test('with the page closed, only a send that nobody confirmed is asked for', async () => {
  const one = setup();
  for (let count = 0; count < 250; count++) one.act(ana, count * minute);
  one.act(bia, 5 * minute, lost);
  one.open();
  await settle();
  assert.equal(one.agents.needsYou(), true);
  assert.deepEqual(why(one.agents), ['unconfirmed']);
  assert.equal(one.asked('request'), 1);
  // Nor names, nor what the messages say.
  assert.equal(one.asked('chat') + one.asked('contact'), 0);
  assert.equal(one.asked('messages'), 0);

  // Each change of the account asks only for what is new in the journal.
  const before = one.asked('events');
  one.change();
  await settle();
  assert.equal(one.asked('events'), before + 1);
});

test('an old failure asks for nobody, and one that was seen neither', async () => {
  const one = setup();
  one.act(ana, 8 * 24 * 60 * minute, lost);
  one.open();
  await settle();
  assert.equal(one.agents.needsYou(), false);
  one.act(bia, minute, lost);
  one.change();
  await settle();
  assert.equal(one.agents.needsYou(), true);
  let values = { agentsSeen: { velha: 1 } } as unknown as PreferenceValues;
  const preferences = {
    snapshot: () => values,
    set: async (some: Partial<PreferenceValues>) =>
      void (values = { ...values, ...some }),
  };
  one.agents.remember(preferences);
  const [field] = one.agents.fields(null);
  one.agents.leaveFor(field!, true);
  assert.equal(one.agents.needsYou(), false);
  // The next time that the app opens it is still seen, by the ID of its message alone.
  const [act] = field!.acts;
  assert.deepEqual(values.agentsSeen, { [act!.messageId!]: act!.at });
  const again = new Agents(one.call, new Everyone(one.call), one.accounts);
  one.accounts.receive({ type: 'changed', account });
  await settle();
  assert.equal(again.needsYou(), true);
  again.remember(preferences);
  assert.equal(again.needsYou(), false);
});

test('a send that is confirmed later no longer asks for the person', async () => {
  const one = setup();
  one.act(ana, minute * 2, lost);
  one.open();
  await settle();
  assert.equal(one.agents.needsYou(), true);
  const [key, request] = [...one.world.requests][0]!;
  one.world.requests.set(key, {
    ...(request as object),
    delivery: 'delivered',
  });
  one.change();
  await settle();
  assert.equal(one.agents.needsYou(), false);
});

test('who wrote after an agent asks for the person, until it is read', async () => {
  const one = setup();
  one.act(ana, 3 * 60 * minute);
  one.unread(ana, one.act(ana, 5 * minute));
  one.open();
  await settle();
  assert.deepEqual(why(one.agents), ['answered']);
  // Only in the newest field.
  assert.ok(one.agents.needs().has(one.agents.fields(null)[0]!.key));
  one.world.chats = [];
  one.change();
  await settle();
  assert.equal(one.agents.needsYou(), false);
});

test('an answer of the owner after the agent is not for this page', async () => {
  const one = setup();
  one.act(ana, 5 * minute);
  one.unread(ana, 'do-celular');
  one.open();
  await settle();
  assert.equal(one.agents.needsYou(), false);
});

test('a person who has only a LID in the list is found by the number the agent named', async () => {
  const one = setup();
  const id = one.act(ana, 5 * minute);
  one.unread(anaToo, id, '+12025550101');
  one.open();
  await settle();
  assert.deepEqual(why(one.agents), ['answered']);
});

test('the two addresses of a person are one conversation once the runtime says so', async () => {
  const one = setup();
  one.world.joined = [anaToo, ana];
  one.act(ana, 5 * minute);
  one.act(anaToo, 4 * minute, {}, 'mark-read');
  one.open();
  await settle();
  assert.equal(one.agents.fields(null).length, 2);
  one.agents.show(one.agents.fields(null));
  await settle();
  assert.equal(one.agents.fields(null).length, 1);
  assert.equal(one.agents.of(account)!.nameOf(ana), 'Ana Pipoca');
});

test('the words of the messages leave with the page', async () => {
  const one = setup();
  one.act(ana, 5 * minute);
  one.open();
  await settle();
  const [field] = one.agents.fields(null);
  const desk = one.agents.of(account)!;
  one.agents.show([field!]);
  await settle();
  assert.equal(desk.toldOf(field!.acts[0]!)?.text, 'Oi!');
  one.agents.show(null);
  one.agents.close();
  assert.equal(desk.toldOf(field!.acts[0]!), undefined);
});

test('a runtime from before says so, and is not read to its end', async () => {
  const one = setup({ old: true });
  for (let count = 0; count < 300; count++) one.log('messages.upsert', 1, {});
  one.open();
  await settle();
  const [view] = one.accounts.snapshot();
  assert.equal(missing(view!, one.agents.of(account)), 'old');
  assert.equal(one.asked('events'), 1);
});

test('a favorite sticker that was named alone is of no conversation, and no chat is asked for it', async () => {
  const one = setup();
  one.log('operation-attempt', Date.now(), {
    key: 'agente-figurinha',
    kind: 'favorite-sticker',
  });
  one.open();
  await settle();
  const fields = one.agents.fields(null);
  assert.deepEqual(
    fields.map(({ jid, acts }) => [jid, acts.map(({ kind }) => kind)]),
    [['', ['favorite-sticker']]],
  );
  one.agents.show(fields);
  await settle();
  assert.equal(one.agents.of(account)!.nameOf(''), 'Figurinhas');
  assert.equal(one.asked('chat') + one.asked('contact'), 0);
});
