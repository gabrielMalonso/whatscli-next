import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMessages } from '../conversation/message.ts';
import { togetherWith } from './together.ts';

const kinds = {
  photo: { contentType: 'imageMessage', media: {} },
  video: { contentType: 'videoMessage', media: {} },
  pdf: { contentType: 'documentMessage', media: { fileName: 'exame.pdf' } },
  audio: { contentType: 'audioMessage', media: {} },
  once: { contentType: 'imageMessage', media: { viewOnce: true } },
  text: { contentType: 'conversation', text: 'Oi' },
  notice: { contentType: null, stubType: 1 },
};
type Row = [kind: keyof typeof kinds, minute: number, by?: string];

/** Where those that came with the one at `at` are, among these rows, oldest first. */
function together(rows: readonly Row[], at: number): number[] {
  const messages = readMessages(
    rows
      .map(([kind, minute, by = 'a'], id) => ({
        ...kinds[kind],
        id: String(id),
        timestamp: 1000 + minute * 60,
        fromMe: by === 'me',
        participant: by === 'me' ? null : `${by}@lid`,
      }))
      .toReversed(),
    '12025550123@g.us',
  );
  const message = messages.find(({ id }) => id === String(at))!;
  return togetherWith(message, messages).map(({ id }) => Number(id));
}

test('files of one person come together, whichever is asked, also with their words between', () => {
  const rows: Row[] = [
    ['photo', 0],
    ['text', 1],
    ['video', 2],
    ['audio', 3],
    ['once', 3],
    ['notice', 4, 'b'],
    ['pdf', 12],
  ];
  for (const at of [0, 2, 6]) assert.deepEqual(together(rows, at), [0, 2, 6]);
  for (const at of [1, 3, 4]) assert.deepEqual(together(rows, at), []);
});

test('another person, or a longer time, parts them', () => {
  const rows: Row[] = [
    ['photo', 0],
    ['text', 1, 'b'],
    ['photo', 1],
    ['photo', 11],
    ['photo', 22],
    ['photo', 22, 'me'],
    ['photo', 23, 'me'],
  ];
  assert.deepEqual(together(rows, 0), [0]);
  assert.deepEqual(together(rows, 2), [2, 3]);
  assert.deepEqual(together(rows, 4), [4]);
  assert.deepEqual(together(rows, 6), [5, 6]);
});
