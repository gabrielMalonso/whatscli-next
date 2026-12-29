import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressOf } from './link.ts';

test('a link shows the address that the browser would read', () => {
  for (const [text, address] of [
    ['https://a.invalid/x?y=1', 'https://a.invalid/x?y=1'],
    ['https://ехаmplе.invalid', 'https://xn--mpl-5cdye1i.invalid/'],
    ['mailto:fulano@example.com', 'mailto:fulano@example.com'],
    ['mailto:fulano@example.com?body=oi', null],
    ['mailto:fulano@example.com,outro@example.com', null],
    ['MAILTO:fulano@example.com', null],
    [`https://example.com/${'é'.repeat(2000)}`, null],
    [`mailto:${'a'.repeat(9000)}@example.com`, null],
    ['https://', null],
    ['file:///etc/passwd', null],
    ['javascript:alert(1)', null],
  ] as const)
    assert.equal(addressOf(text), address, text);
});
