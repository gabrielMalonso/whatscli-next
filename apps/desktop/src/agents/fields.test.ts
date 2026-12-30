import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dayOf,
  fieldsOf,
  hoursOf,
  keyOf,
  reachOf,
  rowsOf,
  tally,
} from './fields.ts';
import type { Reason, Tally } from './fields.ts';
import type { Act } from './journal.ts';

const ana = '12025550101@s.whatsapp.net';
const anaToo = '900000001@lid';
const bia = '12025550102@s.whatsapp.net';
let sequence = 0;
const act = (jid: string, when: string, kind = 'send'): Act => ({
  sequence: ++sequence,
  at: new Date(when).getTime(),
  key: `agente-${sequence}`,
  kind,
  jid,
  messageId: `m${sequence}`,
});
const same = (jid: string) => (jid === anaToo ? ana : jid);
const today = 20261229;

test('what is done in one conversation is one field, until a pause of more than an hour', () => {
  const acts = [
    act(ana, '2026-12-29T09:00'),
    act(bia, '2026-12-29T09:01'),
    act(anaToo, '2026-12-29T09:59', 'mark-read'),
    act(ana, '2026-12-29T10:59'),
    // One minute too late.
    act(ana, '2026-12-29T12:00'),
  ];
  const fields = fieldsOf('1', acts, same);
  assert.deepEqual(
    fields.map((field) => [field.acts.length, field.messages.length]),
    [
      [1, 1],
      [3, 2],
      [1, 1],
    ],
  );
  // More in it does not make it another one.
  const more = [...acts, act(ana, '2026-12-29T12:01')];
  assert.equal(fieldsOf('1', more, same)[0]!.key, fields[0]!.key);
});

test('a field past midnight is of the day it ended in, and each act of its own', (t) => {
  // In UTC, as in CI, a day of the wrong zone would be the right one.
  const { TZ } = process.env;
  process.env.TZ = 'America/Sao_Paulo';
  t.after(() => {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  });
  const acts = [act(ana, '2026-12-28T23:50'), act(ana, '2026-12-29T00:10')];
  const [field] = fieldsOf('1', acts, same);
  assert.equal(dayOf(field!.at), today);
  const days = new Map<number, Tally>();
  tally(acts, days);
  assert.equal(days.get(20261228)!.hours[23], 1);
  assert.equal(days.get(today)!.hours[0], 1);
});

test('messages of every kind count together, and each other kind by itself', () => {
  const days = new Map<number, Tally>();
  const at = '2026-12-29T15:00';
  tally(
    ['send', 'send-media', 'forward', 'archive', 'react'].map((kind) =>
      act(ana, at, kind),
    ),
    days,
  );
  const { kinds, hours, messages } = days.get(today)!;
  assert.deepEqual(
    [...kinds],
    [
      ['send', 3],
      ['archive', 1],
      ['react', 1],
    ],
  );
  assert.deepEqual([hours[15], messages[15]], [5, 3]);
});

test('the bars are of a day of work, and longer when something was done out of it', () => {
  const counts = Array.from({ length: 24 }, () => 0);
  assert.deepEqual([hoursOf(counts)[0], hoursOf(counts).at(-1)], [7, 20]);
  counts[3] = counts[22] = 1;
  assert.deepEqual([hoursOf(counts)[0], hoursOf(counts).at(-1)], [3, 22]);
});

test('what needs the person stands first, and nowhere else', () => {
  const [old, late, mark] = [
    act(ana, '2026-12-28T15:00'),
    act(bia, '2026-12-29T15:00'),
    act(ana, '2026-12-29T16:00', 'archive'),
  ];
  const fields = fieldsOf('1', [old, late, mark], same);
  const why = (of: string): readonly Reason[] =>
    of === `1 ${old.sequence}` ? ['unconfirmed'] : [];
  const shown = (filter: 'all' | 'messages' | 'needs') =>
    rowsOf(fields, {
      filter,
      hour: null,
      today,
      reasons: ({ key }) => why(key),
      onTop: ({ key }) => why(key).length > 0,
    }).map((row) =>
      row.type === 'title' ? row.key : row.field.acts[0]!.sequence,
    );
  assert.deepEqual(shown('all'), [
    'needs',
    old.sequence,
    `${today}`,
    mark.sequence,
    late.sequence,
  ]);
  assert.deepEqual(shown('messages'), [
    'needs',
    old.sequence,
    `${today}`,
    late.sequence,
  ]);
  assert.deepEqual(shown('needs'), ['needs', old.sequence]);
});

test('the row being read stays on the page when another account brings many above it', () => {
  const rowsWith = (acts: readonly Act[]) =>
    rowsOf(fieldsOf('1', acts, same), {
      filter: 'all',
      hour: null,
      today,
      reasons: () => [],
      onTop: () => false,
    });
  const minutes = (from: number) =>
    Array.from({ length: 50 }, (_, index) =>
      act(
        `1202555${1000 + from + index}@s.whatsapp.net`,
        `2026-12-29T${from ? 11 : 10}:${10 + index}`,
      ),
    );
  const few = minutes(0);
  const read = keyOf(rowsWith(few)[20]!);
  const rows = rowsWith([...few, ...minutes(100)]);
  assert.equal(reachOf(rows, 40, undefined, 40), 40);
  const reach = reachOf(rows, 40, read, 40);
  const drawn = rows.slice(0, reach).map(keyOf);
  assert.ok(drawn.includes(read));
  // With some below it, or the page could not scroll that far.
  assert.ok(drawn.length > drawn.indexOf(read) + 10);
});
