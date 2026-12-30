import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { proto } from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';
import { CommandError } from '../src/errors.js';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { namesOf, SavedContacts } from '../src/saved-contacts.js';
import { Store } from '../src/store.js';
import { contact, contactServer } from './fixtures/contact-server.js';
import { tempDir } from './helpers.js';

const pn = '12025550101@s.whatsapp.net';
const otherPn = '12025550102@s.whatsapp.net';
const lid = '900000000000101@lid';
const bia = {
  fullName: 'Bia Rocha',
  firstName: 'Bia',
  saveOnPrimaryAddressbook: true,
};

function setup(t: TestContext) {
  const whatsapp = contactServer(t);
  const store = new Store(tempDir(t));
  for (const [id, key] of Object.entries(whatsapp.server.keys))
    store.set('app-state-sync-key', id, key);
  const account = { me: '12025550199@s.whatsapp.net' };
  const contacts = new SavedContacts(store, {
    connected: () => whatsapp.socket as unknown as WASocket,
    me: () => account.me,
    send: () => assert.fail('Asking writes nothing'),
  });
  t.after(async () => {
    await contacts.close();
    store.close();
  });
  return { ...whatsapp, store, contacts, account };
}
const refused = (reason: string, cause?: string) => (error: unknown) => {
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, 'PRECONDITION_FAILED');
  assert.deepEqual(error.details, { reason, ...(cause ? { cause } : {}) });
  return true;
};

test('a contact is read whole from WhatsApp the first time, and then only what changed', async (t) => {
  const { server, asked, contacts, store } = setup(t);
  await server.add(contact(pn, bia), contact(otherPn, { fullName: 'Caio' }));
  const before = store.db.prepare('SELECT total_changes() AS n').get();
  assert.deepEqual(await contacts.of(pn), {
    jid: pn,
    saved: true,
    firstName: 'Bia',
    lastName: 'Rocha',
    onPhone: true,
  });
  assert.deepEqual(asked, [{ version: 0, snapshot: true }]);

  // Another device renames one and takes another out.
  await server.add(
    contact(pn, { ...bia, fullName: 'Bia Lima' }),
    contact(otherPn, null),
  );
  assert.partialDeepStrictEqual(await contacts.of(pn), { lastName: 'Lima' });
  assert.deepEqual(await contacts.of(otherPn), { jid: otherPn, saved: false });
  assert.deepEqual(asked.slice(1), [
    { version: 2, snapshot: false },
    { version: 4, snapshot: false },
  ]);
  // Neither the contacts nor the place in the collection that the SDK follows were written.
  assert.deepEqual(
    store.db.prepare('SELECT total_changes() AS n').get(),
    before,
  );
});

test('two requests at once read one after the other', async (t) => {
  const { server, asked, contacts } = setup(t);
  await server.add(contact(pn, bia));
  const both = await Promise.all([contacts.of(pn), contacts.of(otherPn)]);
  assert.deepEqual(
    both.map(({ saved }) => saved),
    [true, false],
  );
  assert.deepEqual(
    asked.map(({ version }) => version),
    [0, 1],
  );
});

test('a contact with something that this version does not know is refused', async (t) => {
  const { server, contacts } = setup(t);
  // The core of the SDK drops this one from every notice, and it must not be lost.
  await server.add(contact(otherPn, { ...bia, nonE2EeType: 1 }));
  assert.partialDeepStrictEqual(await contacts.of(otherPn), { saved: true });
  // A field that nobody has a name for yet, as a newer WhatsApp would write it.
  const { ContactAction } = proto.SyncActionValue;
  const encode = ContactAction.encode.bind(ContactAction);
  const mocked = t.mock.method(
    ContactAction,
    'encode',
    (...args: Parameters<typeof encode>) => {
      const writer = encode(...args);
      writer.uint32(250).string('new');
      return writer;
    },
  );
  await server.add(contact(pn, bia));
  mocked.mock.restore();
  await assert.rejects(contacts.of(pn), refused('unknown-contact-fields'));
  // Or the same fields, of a later version of the record.
  await server.add({ ...contact(pn, bia), apiVersion: 3 });
  await assert.rejects(contacts.of(pn), refused('unknown-contact-fields'));
  assert.partialDeepStrictEqual(await contacts.of(otherPn), { saved: true });
});

test('after the account gets another key, the newest of the two records of a contact counts', async (t) => {
  const { server, contacts, store } = setup(t);
  const [first] = Object.keys(server.keys);
  await server.add(contact(pn, { fullName: 'Old' }, 1000));
  // Before and after the first one, however the keys are sorted.
  for (const [at, id] of ['AAAA', 'zzzz'].entries()) {
    const key = proto.Message.AppStateSyncKeyData.fromObject({
      keyData: Buffer.alloc(32, 20 + at),
      timestamp: 2,
    });
    store.set('app-state-sync-key', id, key);
    server.useKey(id, key);
    await server.add(contact(pn, { fullName: `New ${id}` }, 2000 + at));
    assert.partialDeepStrictEqual(await contacts.of(pn), {
      firstName: `New ${id}`,
    });
  }
  server.useKey(first!, server.keys[first!]!);
  await server.add(contact(pn, { fullName: 'As new' }, 2001));
  await assert.rejects(
    contacts.of(pn),
    refused('contacts-not-read', 'two-records'),
  );
});

test('what is not read whole is never told, and the next request begins again', async (t) => {
  const { server, state, asked, contacts } = setup(t);
  await server.add(contact(pn, bia), contact(otherPn, { fullName: 'Caio' }));
  // WhatsApp leaves one out, and the hash of the collection tells.
  state.change = (snapshot) => {
    snapshot.records.pop();
    return snapshot;
  };
  await assert.rejects(
    contacts.of(otherPn),
    refused('contacts-not-read', 'incomplete'),
  );
  state.change = (snapshot) => snapshot;
  const { answer } = state;
  state.answer = () => {
    throw new Error('Timed out');
  };
  await assert.rejects(contacts.of(pn), refused('contacts-not-read', 'other'));
  state.answer = answer;
  assert.partialDeepStrictEqual(await contacts.of(pn), { saved: true });
  // A failure half way leaves nothing to go on from.
  state.answer = () => ({ tag: 'iq', attrs: {} }) satisfies BinaryNode;
  await assert.rejects(contacts.of(pn), refused('contacts-not-read', 'other'));
  state.answer = answer;
  assert.partialDeepStrictEqual(await contacts.of(pn), { saved: true });
  assert.deepEqual(
    asked.map(({ version }) => version),
    [0, 0, 0, 2, 0],
  );
});

test('a change that comes as a file, and cannot be brought again, leaves nothing half read', async (t) => {
  const { server, state, asked, contacts } = setup(t);
  await server.add(contact(pn, bia));
  await contacts.of(pn);
  state.apart = true;
  await server.add(contact(pn, { fullName: 'Bia Lima' }));
  // The SDK brings it to check it, and it is brought once more for what the SDK keeps to itself.
  const brought: string[] = [];
  state.file = (path, bytes) => {
    brought.push(path);
    if (brought.length === 2) throw new Error('No connection');
    return bytes;
  };
  await assert.rejects(contacts.of(pn), refused('contacts-not-read', 'other'));
  assert.deepEqual(brought, ['/changes-2', '/changes-2']);
  // It does not go on from there: it begins again.
  assert.partialDeepStrictEqual(await contacts.of(pn), {
    firstName: 'Bia Lima',
  });
  assert.deepEqual(asked.at(-1), { version: 0, snapshot: true });
  await server.add(contact(pn, { fullName: 'Bia Souza' }));
  assert.partialDeepStrictEqual(await contacts.of(pn), {
    firstName: 'Bia Souza',
  });
  assert.equal(brought.at(-1), '/changes-3');
});

test('who is a contact without the number is said, and contradictory evidence is refused', async (t) => {
  const { server, store, contacts } = setup(t);
  await server.add(contact(lid, bia));
  // Nothing says that they are the same person.
  assert.partialDeepStrictEqual(await contacts.of(pn), { saved: false });
  store.observeMapping(pn, lid, 'lid-mapping.update');
  await assert.rejects(contacts.of(pn), refused('saved-without-number'));
  store.observeMapping(otherPn, lid, 'message-key');
  await assert.rejects(contacts.of(pn), refused('mapping-conflict'));
});

test('what was read is forgotten after a while, and with another account', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { server, asked, contacts, account } = setup(t);
  await server.add(contact(pn, bia));
  await contacts.of(pn);
  t.mock.timers.tick(10 * 60_000 - 1);
  await contacts.of(pn);
  t.mock.timers.tick(10 * 60_000);
  await contacts.of(pn);
  account.me = '12025550198@s.whatsapp.net';
  await contacts.of(pn);
  assert.deepEqual(
    asked.map(({ version }) => version),
    [0, 1, 0, 0],
  );
  // Nothing that lives as long as the runtime holds what was read.
  t.mock.timers.tick(10 * 60_000);
  assert.equal(contacts['kept'], undefined);
  assert.equal(contacts['forgetting'], undefined);
  assert.equal(await contacts['line'], undefined);
  assert.deepEqual(getEventListeners(contacts['ending'].signal, 'abort'), []);
});

test('names are told apart only when the whole one begins with the first', () => {
  const names = (fullName?: string, firstName?: string) => {
    const { firstName: first, lastName } = namesOf({
      ...(fullName === undefined ? {} : { fullName }),
      ...(firstName === undefined ? {} : { firstName }),
    });
    return [first, lastName];
  };
  assert.deepEqual(names('Bia Rocha Lima', 'Bia'), ['Bia', 'Rocha Lima']);
  assert.deepEqual(names('Bia Rocha', 'Bia Rocha'), ['Bia Rocha', '']);
  assert.deepEqual(names('Bia Rocha'), ['Bia Rocha', '']);
  assert.deepEqual(names('Rocha, Bia', 'Bia'), ['Rocha, Bia', '']);
  assert.deepEqual(names(undefined, 'Bia'), ['Bia', '']);
  assert.deepEqual(names(), ['', '']);
});

test('the runtime asks WhatsApp with its own socket, and refuses without a connection', async (t) => {
  const { server, socket, asked } = contactServer(t);
  await server.add(contact(pn, bia));
  const directory = tempDir(t);
  const seed = new Store(directory);
  for (const [id, key] of Object.entries(server.keys))
    seed.set('app-state-sync-key', id, key);
  seed.close();
  const events = new EventEmitter();
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    () =>
      ({
        ...socket,
        ev: events,
        ws: { isClosed: true },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
      }) as unknown as WASocket, // Deliberately partial SDK boundary.
  );
  t.after(() => runtime.close());
  runtime.start();
  const ask = () => runtime.execute({ command: 'saved-contact', jid: pn });
  await assert.rejects(ask(), { code: 'PRECONDITION_FAILED' });
  assert.deepEqual(asked, []);
  events.emit('connection.update', { connection: 'open' });
  assert.partialDeepStrictEqual(await ask(), {
    saved: true,
    lastName: 'Rocha',
  });
});

test('saved-contact takes the exact JID of a number', () => {
  assert.deepEqual(parseCommand({ command: 'saved-contact', jid: pn }), {
    command: 'saved-contact',
    jid: pn,
  });
  assert.throws(
    () => parseCommand({ command: 'saved-contact', jid: lid }),
    /exact JID of a number/,
  );
});
