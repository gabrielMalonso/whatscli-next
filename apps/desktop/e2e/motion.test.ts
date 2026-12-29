import assert from 'node:assert/strict';
import { draft, openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const still = (page: Page) =>
  until('nothing to move', () =>
    page.run(() => document.getAnimations().length === 0),
  );

scenario(
  'another chat comes from its side of the list, at its end, and takes the keys at once',
  async (world) => {
    const page = await world.open();
    await page.resize(1000, 900);
    const names = await page.run(() =>
      [...document.querySelectorAll('.row')]
        .filter((row) => row.querySelector('.title'))
        .slice(0, 4)
        .map((row) => row.querySelector('.title')!.textContent),
    );
    const [first, , , fourth] = names as [string, string, string, string];
    const way = () =>
      page.run(
        () => document.querySelector<HTMLElement>('.conversation')!.dataset.way,
      );
    await openChat(page, first);
    assert.equal(await way(), null);
    await openChat(page, fourth);
    assert.equal(await way(), 'down');
    await page.type('oi');
    assert.equal(await draft(page), 'oi');
    await openChat(page, first);
    assert.equal(await way(), 'up');
    await still(page);
    // The place, and the scroll bar, are those of an area that stands still.
    const { left, bar } = await page.run(() => {
      const area = document.querySelector('.conversation .area')!;
      const own = document.querySelector('.history > scroll-bar');
      return {
        left: area.scrollHeight - area.scrollTop - area.clientHeight,
        bar:
          own &&
          own.getBoundingClientRect().top - area.getBoundingClientRect().top,
      };
    });
    assert.ok(left < 8, String(left));
    assert.ok(bar === null || Math.abs(bar) < 1, String(bar));
  },
);

scenario(
  'the settings close at once, and what they leave looks the same and goes',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Capitão Cenoura');
    await page.click('button', 'Configurações');
    const way = () =>
      page.run(
        () => document.querySelector<HTMLElement>('.options')!.dataset.way,
      );
    assert.equal(await way(), null);
    await page.click('button', 'Áudio');
    assert.equal(await way(), 'down');
    await page.click('button', 'Lista');
    assert.equal(await way(), 'up');
    await still(page);
    const [open, picture] = await page.run(() => {
      // As it comes: on a slow machine it can be gone at the next turn of the page.
      type Picture = (string | boolean | null)[];
      let picture = null as Picture | null;
      const seen = new MutationObserver(() => {
        const left = document.querySelector<HTMLElement>('.leaving');
        if (left)
          picture ??= [
            left.inert,
            left.getAnimations().length > 0,
            left.querySelector('h2')!.textContent,
          ];
      });
      seen.observe(document.body, { childList: true });
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      return new Promise<[number, Picture | null]>((done) => {
        setTimeout(() => {
          seen.disconnect();
          done([document.querySelectorAll('dialog.settings').length, picture]);
        });
      });
    });
    assert.equal(open, 0);
    // Nobody reaches it, and it fades: one that does not would never be seen.
    assert.deepEqual(picture, [true, true, 'Lista']);
    await page.click('textbox', 'Mensagem');
    await page.type('oi');
    assert.equal(await draft(page), 'oi');
    await until('the picture to go', () =>
      page.run(() => !document.querySelector('.leaving')),
    );
  },
);
