import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Doing } from '../actions/doing.ts';
import type { Lasts, Mute } from '../bridge.ts';
import { Mutes } from './mutes.ts';
import { problemsOf, wordOf } from '../toasts/heard.ts';

const hour = 3_600_000;
const mute = (account: string, jids: string[], until: number | null) => ({
  account,
  jids,
  until,
});

test('a chat is muted in its account, under any address, until its time', (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const mutes = new Mutes(() => Promise.reject(new Error()));
  let told = 0;
  mutes.subscribe(() => told++);
  mutes.receive({
    type: 'accounts',
    accounts: [],
    snoozed: [],
    muted: [
      mute('1', ['7@lid', '12025550101@s.whatsapp.net'], 8 * hour),
      mute('1', ['8@lid'], null),
    ],
  });
  assert.equal(told, 1);
  assert.ok(mutes.has('1', ['12025550101@s.whatsapp.net']));
  assert.ok(!mutes.has('2', ['7@lid']));
  assert.equal(mutes.snapshot().length, 2);
  t.mock.timers.tick(8 * hour);
  // Whoever shows it hears that it is over.
  assert.equal(told, 2);
  assert.ok(!mutes.has('1', ['7@lid']) && mutes.has('1', ['8@lid']));
  assert.deepEqual(mutes.snapshot(), [mute('1', ['8@lid'], null)]);
});

test('it shows what was kept, and says why when it was not', async () => {
  const asked: unknown[] = [];
  let kept: Mute[] | null = [mute('1', ['7@lid'], null)];
  const mutes = new Mutes((account, jids, lasts: Lasts | null) => {
    asked.push([account, jids, lasts]);
    return kept
      ? Promise.resolve(kept)
      : // As the window rejects, which is not an Error.
        Promise.reject({ code: 'NOT_KEPT', message: 'Sem espaço.' });
  });
  const doing = new Doing(() => Promise.reject(new Error()), '1');
  const set = (lasts: Lasts | null) => mutes.set('1', ['7@lid'], lasts, doing);
  await set('always');
  assert.deepEqual(asked, [['1', ['7@lid'], 'always']]);
  assert.equal(wordOf(doing), 'Conversa silenciada');
  assert.ok(mutes.has('1', ['7@lid']));
  kept = null;
  await set(null);
  assert.ok(mutes.has('1', ['7@lid']));
  assert.deepEqual(problemsOf(doing), [
    'Não deu para reativar o som: Sem espaço.',
  ]);
});
