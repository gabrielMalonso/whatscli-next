import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openChat, seesLast, wordsOf } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** What the row of the person's own emoji says to a screen reader, in its order. */
const row = (page: Page) =>
  page.run(() =>
    [
      ...document.querySelectorAll('.menu [aria-label="Meus emojis"] button'),
    ].map(({ ariaLabel }) => ariaLabel),
  );
/** Nothing of the menu is out of the window, whose size is without its part of a pixel. */
const fits = (page: Page) =>
  page.run(() => {
    const { left, top, right, bottom } = document
      .querySelector('[role=menu]')!
      .getBoundingClientRect();
    return (
      left >= 0 &&
      top >= 0 &&
      right < innerWidth + 1 &&
      bottom < innerHeight + 1
    );
  });
/**
 * What is on top where the line under the strip passes the middle of the menu. No click ever
 * lands on that line, so here it takes them: else the page would never name it.
 */
const onLine = (page: Page) =>
  page.run(() => {
    // The content policy of the page takes no new `<style>`.
    const [sheet] = document.styleSheets;
    const last = sheet!.cssRules.length;
    sheet!.insertRule(
      '.layout::before { pointer-events: auto !important; }',
      last,
    );
    const { left, right, top, bottom } = document
      .querySelector('[role=menu]')!
      .getBoundingClientRect();
    const layout = document.querySelector('.layout')!;
    const line = parseFloat(getComputedStyle(layout, '::before').top) + 0.5;
    const found = document.elementFromPoint((left + right) / 2, line);
    sheet!.deleteRule(last);
    if (line < top || line > bottom) return 'the menu is not there';
    return found?.closest('[role=menu]') ? 'menu' : found?.className;
  });

scenario(
  'the emoji of the person are changed in the menu, which sends nothing, and then react once',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const kept = (): unknown =>
      JSON.parse(readFileSync(world.preferences, 'utf8')).emojiOwn;
    const keeps = (...own: string[]) =>
      until(`${own.join(' ')} in the file`, () => {
        try {
          return JSON.stringify(kept()) === JSON.stringify(own);
        } catch {
          return false;
        }
      });
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    const bubble = await wordsOf(page, 'Vamos?');
    await page.rightClick(bubble);
    await page.find('menuitemradio', 'Reagir com ✅');
    assert.deepEqual(await row(page), [
      'Reagir com ✅',
      'Reagir com ❌',
      'Editar emojis',
    ]);

    await page.click('menuitem', 'Editar emojis');
    // The rest of the menu does not answer.
    assert.ok(
      await page.run(() =>
        [...document.querySelectorAll('.menu button')].every(
          (button) =>
            !!button.closest('[inert]') !==
            !!button.closest('[aria-label="Meus emojis"]'),
        ),
      ),
    );
    await page.click('menuitem', 'Adicionar emoji');
    await page.find('dialog', 'Emojis');
    await page.type('cone de fe');
    await page.press('Enter');
    await page.gone('dialog', 'Emojis');
    await keeps('✅', '❌', '🎉');
    // One that is there already is not there twice.
    await page.click('menuitem', 'Adicionar emoji');
    await page.type('cone de fe');
    await page.press('Enter');
    await page.gone('dialog', 'Emojis');
    assert.deepEqual(kept(), ['✅', '❌', '🎉']);
    await page.click('menuitem', 'Trocar ❌');
    await page.type('uvas');
    // The first Esc is of the panel, the second of what is being changed, the third of the menu.
    await page.press('Escape');
    await page.gone('dialog', 'Emojis');
    await page.find('menuitem', 'Pronto');
    await page.click('menuitem', 'Trocar ❌');
    await page.type('uvas');
    await page.press('Enter');
    await keeps('✅', '🍇', '🎉');
    await page.click('menuitem', 'Remover ✅');
    await keeps('🍇', '🎉');
    await page.press('Escape');
    await page.find('menuitemradio', 'Reagir com 🎉');
    assert.deepEqual(account.actions, []);

    await page.click('menuitemradio', 'Reagir com 🎉');
    await until('the reaction', () => account.actions.length > 0);
    await until('the reaction in its bubble', () =>
      page.run(
        () => !document.querySelector('[aria-label="Reação a caminho"]'),
      ),
    );
    assert.deepEqual(
      account.actions.map(({ command, jid, emoji }) => [command, jid, emoji]),
      [['react', '12025550103@s.whatsapp.net', '🎉']],
    );
    assert.deepEqual(other.actions, []);
    // It has the mark in every menu of that message, and what was only put there is not of late.
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.find('menuitemradio', 'Remover 🎉');
    const { emojiReacted } = JSON.parse(
      readFileSync(world.preferences, 'utf8'),
    );
    assert.deepEqual(emojiReacted, []);
  },
  { actions: ['react'] },
);

scenario(
  'the keyboard reaches all of the row, also with none in it, and the menu stays in the window',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(480, 900);
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    /** The name of what has the keyboard. */
    const focused = () => page.run(() => document.activeElement!.ariaLabel);
    const goes = async (key: Parameters<Page['press']>[0], name: string) => {
      await page.press(key);
      assert.equal(await focused(), name);
    };
    await page.run(() => {
      const more = [...document.querySelectorAll('.bubble .more')].at(-1);
      (more as HTMLElement).click();
    });
    await page.find('menuitemradio', 'Reagir com ✅');
    assert.ok(await fits(page));
    await goes('ArrowDown', 'Reagir com 👍');
    await goes('ArrowDown', 'Reagir com ✅');
    await goes('ArrowRight', 'Reagir com ❌');
    await goes('ArrowRight', 'Editar emojis');
    await goes('ArrowUp', 'Outros emojis');
    await goes('ArrowDown', 'Editar emojis');
    await page.press('Enter');
    await page.find('menuitem', 'Pronto');
    await goes('Home', 'Trocar ✅');
    await goes('ArrowRight', 'Remover ✅');
    // The next one takes the keyboard when the one that had it goes.
    await goes('Enter', 'Trocar ❌');
    await goes('ArrowRight', 'Remover ❌');
    await goes('Enter', 'Adicionar emoji');
    await goes('ArrowRight', 'Pronto');
    await page.press('Enter');
    assert.deepEqual(await row(page), ['Editar emojis']);
    await page.press('Enter');
    await goes('ArrowLeft', 'Adicionar emoji');
    await page.press('Enter');
    await page.find('dialog', 'Emojis');
    await page.type('uvas');
    await page.press('Enter');
    await page.gone('dialog', 'Emojis');
    await page.find('menuitem', 'Trocar 🍇');
    assert.equal(await focused(), 'Adicionar emoji');
    assert.ok(await fits(page));
    await page.press('Escape');
    await page.press('Escape');
    await page.gone('menuitemradio', /./);
    // Also where the window is lower than the menu, which then scrolls: the smallest, at 150%.
    await page.resize(480, 320);
    for (const zoom of [110, 125, 150]) {
      await page.press('Control', '+');
      await until(`a zoom of ${zoom}%`, () =>
        page.run((width) => innerWidth === width, Math.floor(48_000 / zoom)),
      );
    }
    await page.drawn();
    await page.run(() => {
      const more = [...document.querySelectorAll('.bubble .more')].at(-1);
      (more as HTMLElement).click();
    });
    await page.find('menuitemradio', 'Reagir com 🍇');
    assert.ok(await fits(page));
    // It is high enough here to reach the line under the strip, which it covers.
    assert.equal(await onLine(page), 'menu');
    await page.press('End');
    assert.ok(
      await page.run(() => {
        const { top, bottom } = document.activeElement!.getBoundingClientRect();
        return top >= 0 && bottom < innerHeight + 1;
      }),
    );
    assert.deepEqual(account.actions, []);
  },
);
