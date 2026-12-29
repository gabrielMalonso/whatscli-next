import assert from 'node:assert/strict';
import { test } from 'node:test';
import { written } from './written.ts';

const ana = '900000001@lid';
const maria = '900000002@lid';
const names: Record<string, string> = { [ana]: 'Ana', [maria]: 'Ana Maria' };
const name = (jid: string) => names[jid] ?? 'Pessoa';

test('a mention is written with its name and goes back as its number', () => {
  const stored = 'Oi @900000001 e @900000002, veja @123';
  const { text, back } = written(stored, [ana, maria], name);
  assert.equal(text, 'Oi @Ana e @Ana Maria, veja @123');
  assert.equal(back(text), stored);
  assert.equal(
    back('Só @Ana Maria. @Anabela não'),
    'Só @900000002. @Anabela não',
  );
  const plain = written('$& (oi) @5', [], name);
  assert.equal(plain.text, '$& (oi) @5');
  assert.equal(plain.back('novo @Ana'), 'novo @Ana');
});

test('a name that could be two people stays a number', () => {
  for (const [text, mentions, called] of [
    ['@900000001 @900000002', [ana, maria], () => 'Ana'],
    ['@900000001', [ana, '900000001@s.whatsapp.net'], (jid: string) => jid],
    // The words after the name would make it someone else's, or nobody's.
    ['@900000001 Maria chegou, @900000002', [ana, maria], name],
    ['@900000001s chegaram', [ana], name],
    // The person wrote it, and it mentions nobody.
    ['@Ana @900000001', [ana], name],
  ] as const) {
    const result = written(text, mentions, called);
    assert.equal(result.text, text);
    assert.equal(result.back(text), text);
  }
});
