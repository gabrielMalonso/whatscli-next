import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressOf } from './link.ts';

test('a link shows the address that the browser would read', () => {
  for (const [text, address] of [
    ['https://a.invalid/x?y=1', 'https://a.invalid/x?y=1'],
    ['https://ехаmplе.invalid', 'https://xn--mpl-5cdye1i.invalid/'],
    ['https://', null],
    ['file:///etc/passwd', null],
    ['javascript:alert(1)', null],
  ] as const)
    assert.equal(addressOf(text), address, text);
});
