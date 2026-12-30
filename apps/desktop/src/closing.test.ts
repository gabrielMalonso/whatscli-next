import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whyOpen } from './closing.ts';

test('an app that stays open says how to end it, and what would be lost, in one short line', () => {
  const nothing = { mac: true, loses: false, audio: false, text: false };
  assert.equal(whyOpen(nothing), 'Aperte ⌘Q de novo para sair');
  const loses = { ...nothing, loses: true };
  assert.equal(whyOpen({ ...loses, text: true }), whyOpen(nothing));
  assert.equal(
    whyOpen({ ...loses, text: true, audio: true }),
    'Áudio por enviar. ⌘Q de novo',
  );
  assert.equal(whyOpen(loses), 'Ação a caminho. ⌘Q de novo');
  const window = { ...loses, mac: false };
  assert.equal(whyOpen({ ...window, text: true }), 'Feche de novo para sair');
  assert.equal(whyOpen(window), 'Ação a caminho. Feche de novo');
  assert.equal(
    whyOpen({ ...window, audio: true }),
    'Áudio por enviar. Feche de novo',
  );
});
