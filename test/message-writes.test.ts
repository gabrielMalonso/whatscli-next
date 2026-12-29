import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandError } from '../src/errors.js';
import {
  configureObservability,
  queryObservability,
} from '../src/observability.js';
import type { Command } from '../src/protocol.js';
import type { Store } from '../src/store.js';
import {
  fixture,
  group,
  lid,
  pn,
  refusal,
  text,
} from './fixtures/send-runtime.js';

process.umask(0o077);
const now = Math.floor(Date.now() / 1000);
const mine = { id: 'recent', fromMe: true };

/** What acts on one message, with a message to act on. Its own tests say what each one does. */
const commands = {
  react: { command: 'react', emoji: '👍' },
  'pin-message': { command: 'pin-message', value: true, duration: '7d' },
  delete: { command: 'delete', for: 'everyone' },
  edit: { command: 'edit', text: 'Fictional fix' },
  star: { command: 'star', value: true },
  'delete-for-me': { command: 'delete', for: 'me' },
};
type Name = keyof typeof commands;
const names = Object.keys(commands) as Name[];
/** The others change the account's own state, and go as an app-state patch. */
const sends = names.slice(0, 4);
const act = (name: Name, jid: string, change: object = {}): Command =>
  ({ key: name, jid, target: mine, ...commands[name], ...change }) as Command;

const recent = (...jids: string[]) => {
  return (store: Store) => {
    for (const jid of jids)
      store.observeMessage(
        text(jid, 'recent', { fromMe: true }, { messageTimestamp: now - 60 }),
        false,
      );
  };
};
type Fixture = ReturnType<typeof fixture>;
const reached = (f: Fixture) => f.sends.length + f.patches.length;

for (const name of names)
  test(`${name} goes only to the recipient that is allowed`, async () => {
    const f = fixture({ allowedJid: pn, seed: recent(pn, lid) });
    try {
      await assert.rejects(
        f.send(act(name, lid)),
        refusal('recipient-not-allowed'),
      );
      assert.equal(await f.request(name), null);
      assert.equal(reached(f), 0);
      await f.send(act(name, pn));
      assert.equal(reached(f), 1);
    } finally {
      await f.close();
    }
  });

for (const name of sends)
  test(`${name} asked twice at once with one key is sent once`, async () => {
    const f = fixture({ seed: recent(pn) });
    try {
      // Both wait for the route of the number.
      const [one, two] = await Promise.all([
        f.send(act(name, pn)),
        f.send(act(name, pn)),
      ]);
      assert.equal(one.messageId, two.messageId);
      assert.equal(f.sends.length, 1);
      // The key is one for everything that is sent.
      const both = await Promise.allSettled([
        f.send(act(name, pn, { key: 'shared' })),
        f.send({
          command: 'send',
          key: 'shared',
          jid: pn,
          text: 'Fictional text',
        } as Command),
      ]);
      assert.deepEqual(
        both.map((result) =>
          result.status === 'rejected'
            ? (result.reason as CommandError).code
            : 'sent',
        ),
        ['sent', 'KEY_CONFLICT'],
      );
      assert.equal(f.sends.length, 2);
    } finally {
      await f.close();
    }
  });

for (const name of sends)
  test(`${name} by the number of a person reaches the LID and tells the other devices the number`, async () => {
    const f = fixture({
      route: lid,
      seed: (store) => {
        store.observeMapping(pn, lid, 'lid-mapping.update');
        recent(lid)(store);
      },
    });
    try {
      const { messageId } = await f.send(act(name, pn));
      const [to, , options] = f.sends[0]!;
      assert.equal(to, lid);
      assert.equal(options?.messageId, messageId);
      assert.deepEqual(options?.additionalAttributes, {
        peer_recipient_pn: pn,
      });
    } finally {
      await f.close();
    }
  });

test('a chat known only from a send can be marked, but nothing is sent to it by its LID', async () => {
  const f = fixture({
    seed: (store) => {
      recent(lid)(store);
      store.set('chat-existence', lid, {
        source: 'send-route-server-ack',
        key: 'earlier',
        messageId: 'EARLIER',
        routeFrom: pn,
        routeSource: 'baileys.executeUSyncQuery/lid',
        establishedAt: 1,
      });
    },
  });
  try {
    for (const name of sends)
      await assert.rejects(
        f.send(act(name, lid)),
        refusal('recipient-not-observed'),
        name,
      );
    assert.equal(f.sends.length, 0);
    await f.send(act('star', lid));
    await f.send(act('delete-for-me', lid));
    assert.equal(f.patches.length, 2);
  } finally {
    await f.close();
  }
});

test('an edit or a pin that is refused asks WhatsApp nothing first', async () => {
  let routes = 0;
  const f = fixture({ onRoute: () => routes++, seed: recent(pn) });
  const absent = { target: { id: 'absent', fromMe: true } };
  try {
    for (const name of ['edit', 'pin-message'] as const) {
      await assert.rejects(f.send(act(name, pn, absent)), CommandError);
      assert.equal(routes, 0, name);
      assert.equal(await f.request(name), null);
    }
    await assert.rejects(
      f.send(act('pin-message', group, absent)),
      CommandError,
    );
    assert.equal(f.groupQueries(), 0);
    await f.send(act('edit', pn));
    assert.equal(routes, 1);
  } finally {
    await f.close();
  }
});

test('the record of an execution tells a new action from a repeated one', async () => {
  let directory = '';
  const f = fixture({
    seed: (store) => {
      ({ directory } = store);
      configureObservability(directory, true);
      recent(lid)(store);
    },
  });
  try {
    for (const name of names) {
      await f.send(act(name, lid));
      await f.send(act(name, lid));
    }
  } finally {
    await f.close();
  }
  const { records } = queryObservability(directory, { limit: 100 });
  assert.deepEqual(
    records.flatMap((record) =>
      'invoked' in record ? [[record.invoked, record.replay]] : [],
    ),
    names.flatMap(() => [
      [true, false],
      [false, true],
    ]),
  );
});
