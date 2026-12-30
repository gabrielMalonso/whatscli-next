import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { proto } from 'baileys';
import type { UserFacingSocketConfig, WAPatchCreate, WASocket } from 'baileys';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import type { ContactSeen, SavedContact } from '../src/saved-contacts.js';
import type { RequestRecord } from '../src/store.js';
import { Store } from '../src/store.js';
import { appStateSeam, patchReply } from './fixtures/app-state.js';
import { contact, contactServer } from './fixtures/contact-server.js';
import { tempDir } from './helpers.js';

const pn = '12025550101@s.whatsapp.net';
const otherPn = '12025550102@s.whatsapp.net';
const lid = '900000000000101@lid';
const COLLECTION = 'critical_unblock_low';
const conflict = (synced: boolean) =>
  Object.assign(new Error('Conflict'), {
    data: { appPatches: 'conflict', synced },
    output: { statusCode: 409 },
  });

/** A runtime whose socket takes a patch as the SDK's `appPatches` does, over the version it follows. */
function running(
  t: TestContext,
  { known = true, allowedJid }: { known?: boolean; allowedJid?: string } = {},
) {
  const whatsapp = contactServer(t);
  const { server } = whatsapp;
  const directory = tempDir(t);
  const seed = new Store(directory);
  for (const [id, key] of Object.entries(server.keys))
    seed.set('app-state-sync-key', id, key);
  if (known) seed.observeMapping(pn, lid, 'lid-mapping.update');
  seed.close();
  const events = new EventEmitter();
  const appState = appStateSeam();
  const patches: WAPatchCreate[] = [];
  let config: UserFacingSocketConfig;
  let followed = 0;
  const follow = async (version: number) => {
    followed = version;
    await config.auth.keys.set({
      'app-state-sync-version': {
        [COLLECTION]: { version, hash: Buffer.alloc(128), indexValueMap: {} },
      },
    });
  };
  const hooks = {
    /** Before WhatsApp gets a patch. */
    before: async (): Promise<unknown> => undefined,
    /** What WhatsApp answers, when not that it took it. */
    reply: undefined as (() => never) | undefined,
  };
  /** Its own patches wait for each other, and one goes over another without a conflict. */
  let line: Promise<unknown> = Promise.resolve();
  const take = async (patch: WAPatchCreate) => {
    await hooks.before();
    if (followed !== server.version) {
      await follow(server.version);
      throw conflict(true);
    }
    patches.push(patch);
    await server.add(patch);
    hooks.reply?.();
    const { version } = server;
    const reply = patchReply(version, { name: COLLECTION });
    assert.ok(appState.reply(patch, version, reply));
    await follow(version);
  };
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: true,
      ...(allowedJid ? { allowedJid } : {}),
    },
    (given) => {
      // What the SDK writes for the account it does not tell.
      assert.equal(given.emitOwnEvents, false);
      config = given;
      appState.connect(given);
      return {
        ...whatsapp.socket,
        ev: events,
        ws: { isClosed: true },
        appPatches: ([patch]: WAPatchCreate[]) => {
          const turn = line.then(() => take(patch!));
          line = turn.catch(() => undefined);
          return turn;
        },
        end: async () => {
          events.emit('connection.update', { connection: 'close' });
        },
      } as unknown as WASocket; // Deliberately partial SDK boundary.
    },
  );
  t.after(() => runtime.close());
  runtime.start();
  events.emit('connection.update', { connection: 'open' });
  const ask = async (jid = pn) =>
    (await runtime.execute({ command: 'saved-contact', jid })) as SavedContact;
  return {
    ...whatsapp,
    hooks,
    patches,
    runtime,
    ask,
    disconnect: () =>
      events.emit('connection.update', { connection: 'connecting' }),
    /** Another device writes, and the SDK is told now or only finds out later. */
    async elsewhere(change: WAPatchCreate, isTold = true) {
      await server.add(change);
      if (isTold) await follow(server.version);
    },
    async save(
      command: Partial<Extract<Command, { command: 'save-contact' }>>,
    ) {
      const { jid: _, ...was } = await ask(command.jid);
      return (await runtime.execute({
        command: 'save-contact',
        jid: pn,
        key: 'k',
        firstName: 'Bia',
        lastName: 'Rocha',
        onPhone: true,
        was: was as ContactSeen,
        ...command,
      })) as RequestRecord;
    },
    name: async (jid: string) =>
      (
        (await runtime.execute({ command: 'contact', jid })) as ReturnType<
          Store['contactView']
        >
      ).contacts.find(({ metadata }) => metadata.name)?.metadata.name?.value,
  };
}
const written = ({ syncAction }: WAPatchCreate) => syncAction.contactAction;

test('a new contact goes to WhatsApp once, and has its name here when it was accepted', async (t) => {
  const { elsewhere, save, patches, hooks, name, runtime, ask } = running(t);
  await elsewhere(contact(otherPn, { fullName: 'Caio' }));
  let during: unknown;
  hooks.before = async () => {
    during = [
      await runtime.execute({ command: 'request', key: 'k' }),
      await name(lid),
    ];
  };
  const done = await save({});
  // The intent was there before anything left, and the name was not told ahead.
  assert.partialDeepStrictEqual(during, [{ attempt: 'uncertain' }, undefined]);
  assert.partialDeepStrictEqual(done, {
    messageId: null,
    attempt: 'sdk-returned',
    errorObserved: false,
    appStateResponse: { collection: COLLECTION, status: 'version-matched' },
  });
  assert.equal(patches.length, 1);
  assert.partialDeepStrictEqual(patches[0], {
    type: COLLECTION,
    index: ['contact', pn],
    apiVersion: 2,
    operation: proto.SyncdMutation.SyncdOperation.SET,
  });
  assert.deepEqual(written(patches[0]!), {
    fullName: 'Bia Rocha',
    firstName: 'Bia',
    lidJid: lid,
    saveOnPrimaryAddressbook: true,
  });
  assert.deepEqual(
    [await name(pn), await name(lid)],
    Array(2).fill('Bia Rocha'),
  );
  assert.partialDeepStrictEqual(await ask(), { saved: true, onPhone: true });

  // The same key never writes again, and is of that change only.
  assert.deepEqual(await save({ was: { saved: false } }), done);
  await assert.rejects(save({ was: { saved: false }, lastName: 'Lima' }), {
    code: 'KEY_CONFLICT',
  });
  assert.equal(patches.length, 1);
});

test('a change keeps everything else that WhatsApp has of the contact', async (t) => {
  const { elsewhere, save, patches, ask } = running(t);
  const whole = {
    fullName: 'Rocha, Bia',
    firstName: 'Bia',
    lidJid: lid,
    pnJid: pn,
    username: 'bia',
    birthday: '01-02',
    nonE2EeType: 1,
  };
  await elsewhere(contact(pn, whole));
  const { jid: _, ...seen } = await ask();
  assert.deepEqual(seen, {
    saved: true,
    firstName: 'Rocha, Bia',
    lastName: '',
    onPhone: null,
  });
  // Only the switch: the names stay as they were written, also apart.
  await save({ firstName: 'Rocha, Bia', lastName: '', key: 'switch' });
  assert.deepEqual(
    { ...written(patches[0]!) },
    { ...whole, saveOnPrimaryAddressbook: true },
  );
  await save({ lastName: '', onPhone: false, key: 'name' });
  assert.deepEqual(
    { ...written(patches[1]!) },
    {
      ...whole,
      fullName: 'Bia',
      firstName: 'Bia',
      saveOnPrimaryAddressbook: false,
    },
  );
});

test('a contact that another device changed is never written over', async (t) => {
  const { elsewhere, save, patches, runtime, hooks, ask } = running(t);
  await elsewhere(contact(pn, { fullName: 'Bia' }));
  const { jid: _, ...was } = await ask();
  await elsewhere(contact(pn, { fullName: 'Bia Lima' }));
  await assert.rejects(save({ was: was as ContactSeen }), {
    code: 'PRECONDITION_FAILED',
    details: { reason: 'contact-changed' },
  });
  assert.equal(await runtime.execute({ command: 'request', key: 'k' }), null);

  // It changes after the last look, and only WhatsApp knows: it refuses the patch.
  hooks.before = async () => {
    hooks.before = async () => undefined;
    await elsewhere(contact(pn, { fullName: 'Bia Souza' }), false);
  };
  assert.partialDeepStrictEqual(await save({ key: 'late' }), {
    attempt: 'uncertain',
    notSent: 'contact-changed',
  });
  assert.deepEqual(patches, []);
  assert.partialDeepStrictEqual(await ask(), { lastName: '' });
});

test('of two changes at once, the second is not written over the first', async (t) => {
  const { elsewhere, save, patches, ask, hooks, runtime } = running(t);
  await elsewhere(contact(pn, { fullName: 'Bia' }));
  const { jid: _, ...was } = await ask();
  // The first one is on its way until the second has nothing left to check.
  hooks.before = async () => {
    hooks.before = async () => undefined;
    while (!(await runtime.execute({ command: 'request', key: 'Lima' })))
      await setImmediate();
    await setImmediate();
  };
  const both = ['Rocha', 'Lima'].map((lastName) =>
    save({ key: lastName, lastName, was: was as ContactSeen }),
  );
  assert.partialDeepStrictEqual(await Promise.all(both), [
    { appStateResponse: { status: 'version-matched' } },
    { attempt: 'uncertain', notSent: 'contact-changed' },
  ]);
  assert.equal(patches.length, 1);
  assert.partialDeepStrictEqual(await ask(), { lastName: 'Rocha' });
});

test('one that waits for another, and has no connection by then, never left', async (t) => {
  const { elsewhere, save, patches, hooks, runtime, disconnect } = running(t);
  await elsewhere(contact(otherPn, { fullName: 'Caio' }));
  hooks.before = async () => {
    while (!(await runtime.execute({ command: 'request', key: 'second' })))
      await setImmediate();
    disconnect();
    throw new Error('Connection Closed');
  };
  const [first, second] = await Promise.all([
    save({}),
    save({ key: 'second' }),
  ]);
  assert.equal(first.notSent, undefined);
  assert.equal(second.notSent, 'contacts-busy');
  assert.deepEqual(patches, []);
});

test('a change of somebody else only makes it look again', async (t) => {
  const { elsewhere, save, patches, hooks } = running(t);
  await elsewhere(contact(otherPn, { fullName: 'Caio' }));
  let times = 0;
  hooks.before = async () => {
    if (times++ < 2)
      await elsewhere(contact(otherPn, { fullName: `Caio ${times}` }), false);
  };
  assert.partialDeepStrictEqual(await save({}), {
    appStateResponse: { status: 'version-matched' },
  });
  assert.equal(patches.length, 1);
  // It does not go on for ever.
  hooks.before = () =>
    elsewhere(contact(otherPn, { fullName: `Caio ${times++}` }), false);
  assert.partialDeepStrictEqual(await save({ key: 'busy', lastName: '' }), {
    attempt: 'uncertain',
    notSent: 'contacts-busy',
  });
  assert.equal(patches.length, 1);
});

test('without a usable answer it is uncertain, and is not repeated', async (t) => {
  const { elsewhere, save, patches, hooks, name, ask } = running(t);
  await elsewhere(contact(otherPn, { fullName: 'Caio' }));
  hooks.reply = () => {
    throw new Error('Timed out');
  };
  const done = await save({});
  assert.partialDeepStrictEqual(done, {
    attempt: 'uncertain',
    errorObserved: true,
  });
  assert.equal(done.notSent, undefined);
  assert.equal(done.appStateResponse, undefined);
  assert.equal(await name(pn), undefined);
  assert.equal(patches.length, 1);
  // Whoever asks again hears what became of it.
  assert.partialDeepStrictEqual(await ask(), {
    saved: true,
    lastName: 'Rocha',
  });
});

test('only a number that WhatsApp gave or confirmed is saved, and only the allowed one', async (t) => {
  const stranger = running(t, { known: false });
  await stranger.elsewhere(contact(otherPn, { fullName: 'Caio' }));
  await assert.rejects(stranger.save({}), {
    details: {
      reason: 'recipient-not-observed',
      next: 'resolve --phone +12025550101',
    },
  });
  const limited = running(t, { allowedJid: otherPn });
  await limited.elsewhere(contact(otherPn, { fullName: 'Caio' }));
  await assert.rejects(limited.save({}), {
    details: { reason: 'recipient-not-allowed' },
  });
  assert.deepEqual([...stranger.patches, ...limited.patches], []);
});

test('save-contact takes whole names, and what the client saw', () => {
  const command = {
    command: 'save-contact',
    jid: pn,
    key: 'k',
    firstName: ' Bia ',
    lastName: '',
    onPhone: true,
    was: { saved: false },
  };
  assert.deepEqual(parseCommand(command), { ...command, firstName: 'Bia' });
  for (const wrong of [
    { jid: lid },
    { firstName: ' ' },
    { lastName: 'a\nb' },
    { onPhone: null },
    { was: undefined },
    { was: { saved: true, firstName: 'Bia', lastName: '' } },
  ])
    assert.throws(() => parseCommand({ ...command, ...wrong }), {
      code: 'INVALID_ARGUMENT',
    });
});
