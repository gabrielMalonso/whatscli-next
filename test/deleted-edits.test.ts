import assert from 'node:assert/strict';
import { StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { initAuthCreds, proto } from 'baileys';
import type { WAMessage, WAMessageKey } from 'baileys';
import { Store } from '../src/store.js';
import { revocation, tempDir } from './helpers.js';

process.umask(0o077);
// Fictional identities only.
const group = '120363000000000077@g.us';
const lid = '900000000000201@lid';
const pn = '12025550101@s.whatsapp.net';
const { MESSAGE_EDIT } = proto.Message.ProtocolMessage.Type;
const isEdit = `instr(json,'"MESSAGE_EDIT"')>0`;

function open(directory: string): Store {
  const store = new Store(directory);
  store.set('auth', 'creds', {
    ...initAuthCreds(),
    me: { id: '12025550199:1@s.whatsapp.net', lid: '900000000000299:1@lid' },
  });
  return store;
}

/** As the SDK gives it: protobuf objects, which are stored with the names of their types. */
function received(
  key: WAMessageKey,
  message: proto.IMessage,
  seconds: number,
): WAMessage {
  return {
    key,
    messageTimestamp: 1700000000 + seconds,
    message: proto.Message.fromObject(message),
  };
}

const text = (key: WAMessageKey): WAMessage =>
  received(key, { conversation: `fictional original ${key.id}` }, 0);

/** A plain edit, as its author names the message. Without a time it cannot follow another edit. */
const edit = (
  key: WAMessageKey,
  target: WAMessageKey,
  words: string,
  time: number | null,
): WAMessage =>
  received(
    key,
    {
      protocolMessage: {
        type: MESSAGE_EDIT,
        key: target,
        editedMessage: { conversation: words },
        timestampMs: time === null ? 0 : (1700000000 + time) * 1000,
      },
    },
    time ?? 1,
  );

function deleteForEveryone(store: Store, key: WAMessageKey): void {
  const { notification, update } = revocation(key);
  store.observeMessage(notification, true, 'notify');
  store.updateMessage(update);
}

test('an edit that failed validation beside its stored original is not searchable after a deletion', (t) => {
  const store = open(tempDir(t));
  try {
    for (const key of [
      { remoteJid: group, id: 'target', fromMe: false, participant: lid },
      { remoteJid: group, id: 'target', fromMe: true },
      { remoteJid: lid, id: 'target', fromMe: false },
    ]) {
      const target = { ...key, fromMe: true };
      store.observeMessage(text(key));
      store.observeMessage(
        edit({ ...key, id: 'valid' }, target, 'fictional second', 10),
      );
      store.observeMessage(
        edit({ ...key, id: 'invalid' }, target, 'fictional leftover', null),
      );
      const found = (words: string) =>
        store.search(words, 10, 0).map((message) => message.key.id);
      assert.deepEqual(found('second'), ['target']);
      assert.deepEqual(found('leftover'), ['invalid']);
      store.deleteMessages({ keys: [key] });
      assert.deepEqual(found('fictional'), []);
    }
  } finally {
    store.close();
  }
});

test('an edit of a stored message that was never decrypted is not searchable after a deletion for everyone', (t) => {
  const store = open(tempDir(t));
  try {
    const key = {
      remoteJid: group,
      id: 'waiting',
      fromMe: false,
      participant: lid,
    };
    store.observeMessage({
      key,
      messageTimestamp: 1700000000,
      messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
    });
    const target = { ...key, fromMe: true };
    store.observeMessage(
      edit({ ...key, id: 'envelope' }, target, 'fictional words', 5),
    );
    assert.equal(store.search('words', 10, 0).length, 1);
    deleteForEveryone(store, key);
    assert.equal(store.search('words', 10, 0).length, 0);
  } finally {
    store.close();
  }
});

test('deletions share one search of the primary key until another edit is stored', (t) => {
  const store = open(tempDir(t));
  try {
    const keys = ['a', 'b', 'c', 'd'].map((id) => ({
      remoteJid: group,
      id,
      fromMe: true,
    }));
    for (const key of keys) store.observeMessage(text(key));
    const searches: string[] = [];
    const all = StatementSync.prototype.all;
    t.mock.method(
      StatementSync.prototype,
      'all',
      function (this: StatementSync, ...values: Parameters<typeof all>) {
        const sql = this.sourceSQL;
        if (sql.startsWith('SELECT') && sql.includes(isEdit))
          searches.push(sql);
        return all.apply(this, values);
      },
    );
    store.deleteMessages({ keys: keys.slice(0, 2) });
    deleteForEveryone(store, keys[2]!);
    assert.equal(searches.length, 1);
    const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${searches[0]}`).all();
    assert.match(String(plan[0]?.detail), /sqlite_autoindex_messages_1/);
    const missing = { remoteJid: group, id: 'missing', fromMe: true };
    store.observeMessage(
      edit({ ...missing, id: 'late' }, missing, 'fictional late', 5),
    );
    assert.equal(store.search('late', 10, 0).length, 1);
    store.deleteMessages({ keys: [missing] });
    assert.equal(store.search('late', 10, 0).length, 0);
    assert.equal(searches.length, 2);
  } finally {
    store.close();
  }
});

test('an own edit that an older build stored with a participant is found', (t) => {
  const store = open(tempDir(t));
  try {
    const missing = { remoteJid: group, id: 'missing', fromMe: true };
    store.observeMessage(
      edit({ ...missing, id: 'envelope' }, missing, 'fictional phone', 5),
    );
    store.db
      .prepare('UPDATE messages SET participant=?')
      .run('900000000000299:2@lid');
    store.deleteMessages({ keys: [missing] });
    assert.equal(store.search('phone', 10, 0).length, 0);
  } finally {
    store.close();
  }
});

test('a text stored in the place of an edit stays searchable', (t) => {
  const store = open(tempDir(t));
  try {
    const key = (id: string) => ({ remoteJid: group, id, fromMe: true });
    store.observeMessage(edit(key('a'), key('b'), 'fictional edit', 5));
    store.deleteMessages({ keys: [key('c')] });
    store.observeMessage(text(key('a')));
    store.deleteMessages({ keys: [key('b')] });
    assert.equal(store.search('original', 10, 0).length, 1);
  } finally {
    store.close();
  }
});

test('an edit that an undone transaction had deleted is still found', (t) => {
  const store = open(tempDir(t));
  try {
    const missing = { remoteJid: group, id: 'missing', fromMe: true };
    const envelope = { ...missing, id: 'envelope' };
    store.observeMessage(edit(envelope, missing, 'fictional back', 5));
    assert.throws(() =>
      store.transaction(() => {
        store.deleteMessages({ keys: [envelope, missing] });
        throw new Error('fictional full disk');
      }),
    );
    assert.equal(store.search('back', 10, 0).length, 1);
    store.deleteMessages({ keys: [missing] });
    assert.equal(store.search('back', 10, 0).length, 0);
  } finally {
    store.close();
  }
});

/** What a search finds, by the ID of each row. */
const found = (store: Store, words: string) =>
  store.search(words, 10, 0).map((message) => message.key.id);

test('an edit whose row was written again is not searchable after a deletion', (t) => {
  const store = open(tempDir(t));
  try {
    const missing = { remoteJid: group, id: 'missing', fromMe: true };
    const envelope = { ...missing, id: 'envelope' };
    store.observeMessage(edit(envelope, missing, 'fictional words', 5));
    store.updateMessage({
      key: envelope,
      update: { status: proto.WebMessageInfo.Status.READ },
    });
    assert.deepEqual(found(store, 'words'), ['envelope']);
    store.deleteMessages({ keys: [missing] });
    assert.deepEqual(found(store, 'words'), []);
  } finally {
    store.close();
  }
});

/** A group message as history sync gives it, with its author only outside the key. */
const fromHistory = (message: WAMessage, participant: string): WAMessage => ({
  ...message,
  key: { ...message.key, participant: null },
  participant,
});

test('an edit of a history copy without author in its key is not searchable after a deletion', (t) => {
  const store = open(tempDir(t));
  try {
    const key = {
      remoteJid: group,
      id: 'target',
      fromMe: false,
      participant: lid,
    };
    store.observeMessage(fromHistory(text(key), lid));
    for (const [id, time] of [
      ['valid', 10],
      ['invalid', null],
    ] as const)
      store.observeMessage(edit({ ...key, id }, key, `fictional ${id}`, time));
    assert.deepEqual(found(store, 'invalid'), ['invalid']);
    store.deleteMessages({ keys: [key] });
    assert.deepEqual(found(store, 'fictional'), []);
  } finally {
    store.close();
  }
});

test('an edit in the other chat of a person is not searchable after a deletion', (t) => {
  for (const [stored, other] of [
    [pn, lid],
    [lid, pn],
  ] as const)
    for (const fromMe of [true, false])
      for (const entireChat of [true, false]) {
        const store = open(tempDir(t));
        try {
          store.observeMapping(pn, lid, 'lid-mapping.update');
          const key = { remoteJid: stored, id: 'original', fromMe };
          const there = { ...key, remoteJid: other };
          store.observeMessage(text(key));
          for (const [id, time] of [
            ['valid', 10],
            ['invalid', null],
          ] as const)
            store.observeMessage(
              edit(
                { ...there, id },
                { ...there, fromMe: true },
                `fictional ${id}`,
                time,
              ),
            );
          assert.deepEqual(found(store, 'invalid'), ['invalid']);
          store.deleteMessages(
            entireChat ? { jid: stored, all: true } : { keys: [key] },
          );
          assert.deepEqual(found(store, 'fictional'), []);
        } finally {
          store.close();
        }
      }
});

test('a deletion leaves searchable the edits of another author, another copy and an unproven pair', (t) => {
  const store = open(tempDir(t));
  try {
    const inGroup = { remoteJid: group, id: 'target', fromMe: false };
    const key = { ...inGroup, participant: lid };
    store.observeMessage(fromHistory(text(key), lid));
    store.observeMessage(
      edit({ ...key, id: 'valid' }, key, 'fictional valid', 10),
    );
    // Somebody else's edit that names the same ID, its author outside the key too.
    const foreign = edit(
      { ...inGroup, id: 'author' },
      { ...inGroup, fromMe: true },
      'fictional kept',
      null,
    );
    store.observeMessage(fromHistory(foreign, '900000000000202@lid'));
    store.deleteMessages({ keys: [key] });

    const direct = (remoteJid: string, id: string) => ({
      remoteJid,
      id,
      fromMe: false,
    });
    const edited = (id: string, target: string, time: number | null) =>
      store.observeMessage(
        edit(
          direct(lid, id),
          { ...direct(lid, target), fromMe: true },
          `fictional ${time === null ? 'kept' : id}`,
          time,
        ),
      );
    // Not known yet to be one person.
    store.observeMessage(text(direct(pn, 'one')));
    edited('pair', 'one', null);
    store.deleteMessages({ keys: [direct(pn, 'one')] });
    assert.deepEqual(found(store, 'kept').sort(), ['author', 'pair']);
    // One person, with a message of the same ID in each chat.
    store.observeMapping(pn, lid, 'lid-mapping.update');
    for (const jid of [pn, lid]) store.observeMessage(text(direct(jid, 'two')));
    edited('second', 'two', 10);
    edited('copy', 'two', null);
    store.deleteMessages({ keys: [direct(pn, 'two')] });
    const kept = found(store, 'kept');
    assert.ok(kept.includes('author') && kept.includes('copy'));
  } finally {
    store.close();
  }
});
