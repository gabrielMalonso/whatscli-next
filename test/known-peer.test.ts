import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Contacts } from '../src/store-contacts.js';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';

const pn = '12025550101@s.whatsapp.net';
const otherPn = '12025550102@s.whatsapp.net';
const lid = '900000000000101@lid';
const otherLid = '900000000000102@lid';

/** What the table says now, read apart from the code under test. */
function halvesInTable(store: Store, jid: string): string[] {
  const rows = store.db
    .prepare('SELECT DISTINCT pn,lid FROM identity_mappings')
    .all()
    .map((row) => [String(row.pn), String(row.lid)] as const);
  const mine = rows.filter((pair) => pair.includes(jid));
  const pair = mine[0];
  if (mine.length !== 1 || !pair) return [jid];
  const alone =
    rows.filter(([one, other]) => one === pair[0] || other === pair[1])
      .length === 1;
  return alone ? [jid, pair[0] === jid ? pair[1] : pair[0]] : [jid];
}

/** Contacts of its own over the store, and how many times it asked the table. */
function counted(store: Store) {
  const asked = { times: 0 };
  const contacts = new Contacts({
    statement: (sql) => {
      asked.times++;
      return store.db.prepare(sql);
    },
    get: (category, id) => store.get(category, id),
    set: (category, id, value) => store.set(category, id, value),
    inTransaction: () => store.db.isTransaction,
  });
  return { asked, contacts };
}

test('a new pair is seen at once, and an ambiguous one stays apart', (t) => {
  const store = new Store(tempDir(t));
  assert.deepEqual(store.halves(pn), [pn]);
  assert.deepEqual(store.halves(lid), [lid]);
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  assert.deepEqual(store.halves(pn), [pn, lid]);
  assert.deepEqual(store.halves(lid), [lid, pn]);

  // The other number contradicts the pair at the LID, and so at the first number.
  store.observeMapping(otherPn, lid, 'message-key', 2);
  for (const jid of [pn, lid, otherPn])
    assert.deepEqual(store.halves(jid), [jid]);
  // One more sighting of the first pair does not pick a side.
  store.observeMapping(pn, lid, 'message-key', 3);
  for (const jid of [pn, lid, otherPn])
    assert.deepEqual(store.halves(jid), [jid]);
  store.close();
});

test('a pair that is rolled back is forgotten, and what it contradicted is back', (t) => {
  const store = new Store(tempDir(t));
  store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  assert.deepEqual(store.halves(pn), [pn, lid]);
  assert.throws(
    () =>
      store.transaction(() => {
        store.observeMapping(pn, otherLid, 'message-key', 2);
        assert.deepEqual(store.halves(pn), [pn]);
        assert.deepEqual(store.halves(otherLid), [otherLid]);
        throw new Error('fictional failure');
      }),
    /fictional failure/,
  );
  assert.deepEqual(store.halves(pn), [pn, lid]);
  assert.deepEqual(store.halves(lid), [lid, pn]);
  assert.deepEqual(store.halves(otherLid), [otherLid]);
  store.close();
});

test('a pair that SQLite rolls back by itself is forgotten, also when the error is caught inside', (t) => {
  const store = new Store(tempDir(t));
  const { page_count: pages } = store.db.prepare('PRAGMA page_count').get()!;
  let after: string[] | undefined;
  assert.throws(() =>
    store.transaction(() => {
      store.observeMapping(pn, lid, 'message-key', 1);
      assert.deepEqual(store.halves(pn), [pn, lid]);
      store.db.exec(`PRAGMA max_page_count=${Number(pages)}`);
      try {
        store.set('fictional', 'big', 'x'.repeat(5_000_000));
      } catch {
        assert.equal(store.db.isTransaction, false);
        after = store.halves(pn);
      }
    }),
  );
  assert.deepEqual(after, [pn]);
  assert.deepEqual(store.halves(pn), [pn]);
  assert.deepEqual(store.halves(lid), [lid]);
  store.close();
});

test('any order of pairs, reads and transactions that fail answers what the table says', (t) => {
  const pns = Array.from({ length: 6 }, (_, i) => `1202555010${i}`);
  const lids = Array.from({ length: 6 }, (_, i) => `90000000000010${i}`);
  const jids = [
    ...pns.map((user) => `${user}@s.whatsapp.net`),
    ...lids.map((user) => `${user}@lid`),
    '120363000000000001@g.us',
  ];
  const seen = { joined: 0, rolledBack: 0 };
  for (let seed = 1; seed <= 25; seed++) {
    let state = seed;
    /** Mulberry32: the same orders in every run. */
    const below = (limit: number): number => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
      return ((value ^ (value >>> 14)) >>> 0) % limit;
    };
    const store = new Store(tempDir(t));
    store.db.exec('PRAGMA synchronous=OFF');
    const check = (): void => {
      // Only some, so that others stay in the map from before.
      for (const jid of jids) {
        if (below(3) === 0) continue;
        const halves = store.halves(jid);
        assert.deepEqual(halves, halvesInTable(store, jid), `seed ${seed}`);
        if (halves.length > 1) seen.joined++;
      }
    };
    const observe = (): void => {
      const one = below(6);
      // Mostly the same person, or everyone is soon ambiguous.
      const other = below(8) ? one : below(6);
      const [number, alias] = [pns[one]!, lids[other]!];
      switch (below(4)) {
        case 0:
          store.observeSdkMapping(number, alias);
          break;
        case 1:
          store.observeSdkMapping(`${alias}_reverse`, number);
          break;
        case 2:
          store.observeContact(
            { id: `${number}@s.whatsapp.net`, lid: `${alias}@lid` },
            'contacts.update',
          );
          break;
        default:
          store.observeMapping(
            `${number}@s.whatsapp.net`,
            `${alias}@lid`,
            'message-key',
          );
      }
    };
    const failing = new Error('fictional failure');
    const transact = (depth: number): void => {
      try {
        store.transaction(() => {
          for (let i = below(3); i >= 0; i--) {
            observe();
            check();
            if (depth < 2 && below(3) === 0) transact(depth + 1);
          }
          if (below(2)) throw failing;
        });
      } catch (error) {
        if (error !== failing) throw error;
        // An outer transaction may go on after the failure of an inner one.
        if (depth && below(2)) throw error;
        if (!depth) seen.rolledBack++;
      }
    };
    for (let i = 0; i < 20; i++) {
      if (below(3)) transact(0);
      else observe();
      check();
    }
    store.close();
  }
  assert.ok(seen.joined > 100 && seen.rolledBack > 100, JSON.stringify(seen));
});

test('the table is asked once for a person, always inside a transaction, and again past the ceiling', (t) => {
  const store = new Store(tempDir(t));
  const { asked, contacts } = counted(store);
  contacts.observeMapping(pn, lid, 'lid-mapping.update', 1);
  const cost = (read: () => unknown): number => {
    const before = asked.times;
    read();
    return asked.times - before;
  };
  const person = (): void => assert.equal(contacts.knownPeer(pn), lid);
  assert.equal(cost(person), 1);
  assert.equal(cost(person), 0);
  assert.equal(
    cost(() => store.transaction(person)),
    1,
  );
  // A sighting of the same pair forgets nothing; another pair does.
  contacts.observeMapping(pn, lid, 'message-key', 2);
  assert.equal(cost(person), 0);
  contacts.observeMapping(otherPn, otherLid, 'message-key', 3);
  assert.equal(cost(person), 1);

  for (let i = 0; i < 10_000; i++)
    assert.equal(contacts.knownPeer(`${800_000_000 + i}@lid`), null);
  assert.equal(cost(person), 1);
  store.close();
});

test('only observeMapping writes the pairs, or the kept answers would be stale', () => {
  const writes = readdirSync('src').flatMap((name) =>
    [
      ...readFileSync(join('src', name), 'utf8').matchAll(
        /\b(?:INTO|UPDATE|DELETE\s+FROM|DROP\s+TABLE)\s+identity_mappings\b/gi,
      ),
    ].map(([write]) => `${name}: ${write}`),
  );
  assert.deepEqual(writes, ['store-contacts.ts: INTO identity_mappings']);
});
