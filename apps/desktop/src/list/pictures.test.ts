import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { AccountState, BridgeEvent, ReadCommand } from '../bridge.ts';
import { ownJid, Pictures } from './pictures.ts';

const one = '12025550100';
const two = '12025550150';
const ana = '12025550101@s.whatsapp.net';
const club = '120363000000000077@g.us';
const person = (n: number) => `${900000000000000 + n}@lid`;

const jpeg = (name: string) => btoa(`\xff\xd8\xff${name}`);
const state = (
  account: string,
  status: AccountState['status'] = 'connected',
  online = true,
): BridgeEvent => ({
  type: 'state',
  account,
  name: 'Livraria Exemplo',
  host: null,
  status,
  online,
  reason: null,
  command: null,
  next: null,
  keepRunning: false,
  outside: false,
  addedHere: false,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Time goes by, and what it starts ends. */
const pass = async (ms: number) => {
  mock.timers.tick(ms);
  await settle();
};

beforeEach(() =>
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 }),
);
afterEach(() => mock.timers.reset());

/** Two connected accounts whose runtime has what `rows` says. */
function start() {
  const asked: { account: string; jids: string[] }[] = [];
  const alive = new Map<string, Blob>();
  const rows = new Map<string, object>();
  let failure: object | null = null;
  let made = 0;
  let told = 0;
  const pictures = new Pictures(
    async (account, command: ReadCommand) => {
      assert.equal(command.command, 'profile-pictures');
      const { jids } = command as { jids: string[] };
      asked.push({ account, jids });
      if (failure) throw failure;
      return {
        pictures: jids.map((jid) => ({
          jid,
          state: 'unknown',
          ...rows.get(`${account} ${jid}`),
        })),
        paused: null,
      };
    },
    {
      toUrl: (blob) => {
        const url = `blob:${made++}`;
        alive.set(url, blob);
        return url;
      },
      dropUrl: (url) => alive.delete(url),
    },
  );
  pictures.subscribe(() => told++);
  pictures.receive(state(one));
  pictures.receive(state(two));
  return {
    pictures,
    asked,
    alive,
    keep: (account: string, jid: string, name: string, more = {}) =>
      rows.set(`${account} ${jid}`, {
        state: 'kept',
        data: jpeg(name),
        ...more,
      }),
    set: (account: string, jid: string, row: object) =>
      rows.set(`${account} ${jid}`, row),
    fail: (error: object | null) => (failure = error),
    told: () => told,
    see(account: string, jid: string) {
      const held = pictures.hold(account, jid);
      held.see(true);
      return held;
    },
  };
}

test('only what stays on screen is asked for, together, and each account has its own', async () => {
  const f = start();
  f.keep(one, ana, 'one');
  f.keep(two, ana, 'two');
  f.see(one, ana);
  f.see(one, club);
  f.see(two, ana);
  f.pictures.hold(one, person(1));
  f.see(one, person(2)).see(false);
  // Not a person nor a group: it would refuse the others too.
  f.see(one, '');
  f.see(one, 'status@broadcast');
  await pass(100);
  assert.deepEqual(f.asked, []);
  await pass(50);
  assert.deepEqual(f.asked, [
    { account: one, jids: [ana, club] },
    { account: two, jids: [ana] },
  ]);
  const [first, second] = [one, two].map((id) => f.pictures.url(id, ana)!);
  assert.notEqual(first, second);
  assert.match(await f.alive.get(first!)!.text(), /one$/);
  assert.match(await f.alive.get(second!)!.text(), /two$/);
  assert.equal(f.pictures.url(one, club), null);
});

test('more than the runtime takes at once go in parts, one after the other', async () => {
  const f = start();
  for (let n = 0; n < 70; n++) f.see(one, person(n));
  await pass(200);
  await pass(0);
  assert.deepEqual(
    f.asked.map(({ jids }) => jids.length),
    [50, 20],
  );
});

test('one on its way is asked for again until it comes, while it is on screen', async () => {
  const f = start();
  f.set(one, ana, { state: 'unknown', pending: true });
  const row = f.see(one, ana);
  await pass(150);
  await pass(2000);
  assert.equal(f.asked.length, 2);
  row.see(false);
  await pass(10_000);
  assert.equal(f.asked.length, 2);
  f.keep(one, ana, 'here');
  row.see(true);
  await pass(150);
  assert.ok(f.pictures.url(one, ana));
  await pass(60_000);
  assert.equal(f.asked.length, 3);
});

test('the same picture again changes nothing; another replaces it, and none takes it off', async () => {
  const f = start();
  f.keep(one, ana, 'old');
  f.see(one, ana);
  await pass(150);
  const url = f.pictures.url(one, ana);
  const told = f.told();
  await pass(5 * 60_000);
  assert.equal(f.asked.length, 2);
  assert.deepEqual([f.pictures.url(one, ana), f.told()], [url, told]);
  f.keep(one, ana, 'new');
  await pass(5 * 60_000);
  assert.notEqual(f.pictures.url(one, ana), url);
  assert.equal(f.alive.size, 1);
  f.set(one, ana, { state: 'none' });
  await pass(5 * 60_000);
  assert.equal(f.pictures.url(one, ana), null);
  assert.equal(f.alive.size, 0);
});

test('what is not a JPEG, or could not be drawn, leaves the initials', async () => {
  const f = start();
  f.set(one, ana, { state: 'kept', data: btoa('<svg/>') });
  f.set(one, club, { state: 'kept', data: '%' });
  f.keep(one, person(1), 'broken');
  for (const jid of [ana, club, person(1)]) f.see(one, jid);
  await pass(150);
  assert.equal(f.pictures.url(one, ana), null);
  assert.equal(f.pictures.url(one, club), null);
  assert.ok(f.pictures.url(one, person(1)));
  f.pictures.refuse(one, person(1));
  await pass(5 * 60_000);
  assert.equal(f.pictures.url(one, person(1)), null);
  assert.equal(f.alive.size, 0);
});

test('an older runtime is asked once, until it comes back', async () => {
  const f = start();
  f.fail({ code: 'INVALID_ARGUMENT' });
  f.see(one, ana);
  await pass(150);
  f.see(one, club);
  await pass(600_000);
  assert.equal(f.asked.length, 1);
  f.fail(null);
  f.keep(one, ana, 'now');
  f.pictures.receive(state(one, 'offline'));
  f.pictures.receive(state(one));
  await settle();
  assert.ok(f.pictures.url(one, ana));
});

test('a runtime that does not know the own picture is asked for it once, until it comes back', async () => {
  const f = start();
  const own = ownJid(one);
  const stranger = { state: 'unknown', reason: 'not-observed' };
  f.set(one, own, stranger);
  f.set(one, ana, stranger);
  f.see(one, own);
  f.see(one, ana);
  await pass(150);
  await pass(60_000);
  // Another person can be seen by the account at any time.
  assert.deepEqual(
    f.asked.map(({ jids }) => jids),
    [[own, ana], [ana]],
  );
  f.keep(one, own, 'mine');
  f.pictures.receive(state(one, 'offline'));
  f.pictures.receive(state(one));
  await settle();
  assert.ok(f.pictures.url(one, own));
  // The last one known stays without the account.
  f.pictures.receive(state(one, 'offline'));
  assert.ok(f.pictures.url(one, own));
});

test('with the account goes what is not in use, and nothing is asked without it or unseen', async () => {
  const f = start();
  f.keep(one, ana, 'used');
  f.keep(one, club, 'left');
  f.keep(two, club, 'other');
  f.see(one, ana);
  f.see(two, club).release();
  const left = f.see(one, club);
  await pass(150);
  left.release();
  assert.ok(f.pictures.url(one, club));
  f.pictures.receive(state(one, 'offline'));
  assert.equal(f.pictures.url(one, club), null);
  assert.ok(f.pictures.url(one, ana));
  const before = f.asked.length;
  await pass(600_000);
  assert.equal(f.asked.length, before);
  f.pictures.setVisible(false);
  f.pictures.receive(state(one));
  await pass(600_000);
  assert.equal(f.asked.length, before);
  f.pictures.setVisible(true);
  await settle();
  assert.equal(f.asked.length, before + 1);
});

test('memory has a ceiling, and what is drawn is never let go', async () => {
  const f = start();
  const big = 'x'.repeat(60_000);
  const used = f.see(one, person(0));
  f.keep(one, person(0), big);
  await pass(150);
  for (let n = 1; n <= 100; n++) {
    f.keep(one, person(n), `${n}${big}`);
    const row = f.see(one, person(n));
    await pass(150);
    row.release();
  }
  assert.ok(f.alive.size < 70 && f.alive.size > 30, String(f.alive.size));
  assert.ok(f.pictures.url(one, person(0)));
  assert.ok(f.pictures.url(one, person(100)));
  assert.equal(f.pictures.url(one, person(1)), null);
  used.release();
});
