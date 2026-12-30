import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { draft, openChat, seesLast, wordsOf } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const holds = (page: Page, whole: string) =>
  until(`"${whole}" in the box`, async () => (await draft(page)) === whole);

scenario(
  'emoji go where the caret is, and an Enter that chooses one sends nothing',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await page.type('Oi, ate');
    for (let letters = 0; letters < 5; letters++) await page.press('ArrowLeft');
    await page.click('button', 'Emojis');
    const panel = await page.find('dialog', 'Emojis');
    await page.find('option', 'Rosto risonho', panel);
    await page.type('m');
    await page.find('option', 'Mãos aplaudindo', panel);
    await page.run(() => {
      document.querySelector('#emoji')!.scrollTop = 900;
    });
    await page.gone('option', 'Mãos aplaudindo');
    // It comes back before it is chosen, or shows its skins.
    await page.press('Shift', 'Enter');
    await page.find('option', 'Mãos aplaudindo', panel);
    assert.deepEqual(await page.all('group', 'Tons de pele'), []);
    await page.press('Shift', 'Enter');
    await page.find('group', 'Tons de pele', panel);
    // As when the scroll that brought it back is told late.
    await page.run(() => {
      document.querySelector('#emoji')!.dispatchEvent(new Event('scroll'));
    });
    await page.find('group', 'Tons de pele', panel);
    await page.press('Escape');
    await holds(page, 'Oi, ate');
    await page.click('button', 'Limpar busca', panel);
    await page.type('cone de fe');
    await page.press('Enter');
    await holds(page, 'Oi🎉, ate');
    // It stays open for another one, of a section, and the text has the keyboard.
    await page.click('tab', 'Comidas e bebidas', panel);
    await page.click('option', 'Uvas', panel);
    await holds(page, 'Oi🎉🍇, ate');
    await page.type('!');
    await holds(page, 'Oi🎉🍇!, ate');
    await page.press('Escape');
    await page.gone('dialog', 'Emojis');

    await page.press('End');
    await page.type(' :cora');
    await page.find('option', /oraç/);
    await page.press('Escape');
    await page.gone('option', /oraç/);
    // Closed, it stays so for this word.
    await page.type('c');
    await holds(page, 'Oi🎉🍇!, ate :corac');
    assert.deepEqual(await page.all('option', /oraç/), []);
    await page.type(' :coracao');
    await page.find('option', 'Coração vermelho');
    await page.press('Enter');
    await until('an emoji in place of the word', async () =>
      / \p{Emoji}\ufe0f?$/u.test(await draft(page)),
    );
    assert.deepEqual(account.actions, []);
    const whole = await draft(page);
    await page.press('Enter');
    await until('the message', () => account.actions.length > 0);
    assert.deepEqual(
      account.actions.map(({ command, text }) => [command, text]),
      [['send', whole]],
    );
    const { emojiUsed } = JSON.parse(readFileSync(world.preferences, 'utf8'));
    assert.deepEqual(emojiUsed.slice(1), ['🍇', '🎉']);
  },
  { actions: ['send'] },
);

scenario(
  'a reaction of the panel leaves once, for the message of its menu',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    const bubble = await wordsOf(page, 'Vamos?');
    await page.rightClick(bubble);
    await page.click('menuitem', 'Outros emojis');
    await page.find('dialog', 'Emojis');
    // What comes meanwhile does not take the place of the message.
    await account.receive('Capitão', 'Esqueça');
    await seesLast(page, 'Esqueça');
    await page.type('cone de fe');
    assert.deepEqual(account.actions, []);
    await page.press('Enter');
    await page.press('Enter');
    await until('the reaction in its bubble, no longer on its way', () =>
      page.run(
        (bubble) =>
          (bubble as unknown as HTMLElement).querySelector(
            '[aria-label="Reações"]',
          )?.textContent === '🎉' &&
          !document.querySelector('[aria-label="Reação a caminho"]'),
        bubble,
      ),
    );
    assert.deepEqual(
      account.actions.map(({ command, jid, emoji }) => [command, jid, emoji]),
      [['react', '12025550103@s.whatsapp.net', '🎉']],
    );
    assert.deepEqual(other.actions, []);
    assert.deepEqual(await page.all('dialog', 'Emojis'), []);
    const kept = JSON.parse(readFileSync(world.preferences, 'utf8'));
    assert.deepEqual([kept.emojiReacted, kept.emojiUsed], [['🎉'], []]);
  },
  { actions: ['react'] },
);
