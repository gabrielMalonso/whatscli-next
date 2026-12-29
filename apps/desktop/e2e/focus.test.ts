import assert from 'node:assert/strict';
import { openChat, filter } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** What has an outline that a person sees, besides the chosen account, which always has one. */
const outlined = (page: Page): Promise<string[]> =>
  page.run(() =>
    [...document.querySelectorAll('body *:not(.tile)')]
      .filter((element) => {
        const { outlineStyle, outlineWidth, outlineColor } =
          getComputedStyle(element);
        return (
          outlineStyle !== 'none' &&
          parseFloat(outlineWidth) > 0 &&
          !/^(transparent|rgba\(.*, 0\))$/.test(outlineColor) &&
          element.checkVisibility({ visibilityProperty: true })
        );
      })
      .map((element) => element.getAttribute('class') ?? element.tagName),
  );

/** On the history, but on no message: one in its middle can be a file, which opens. */
async function clickBeside(page: Page): Promise<void> {
  const { x, y } = await page.run(() => {
    const { left, top, height } = document
      .querySelector('.conversation .area')!
      .getBoundingClientRect();
    return { x: Math.round(left + 6), y: Math.round(top + height / 2) };
  });
  await page.clickAt(x, y);
}

scenario(
  'the outline of the keyboard shows after Tab and the arrows, and never with the mouse',
  async (world) => {
    const page = await world.open();
    // With room for the panel beside the conversation.
    await page.resize(1300, 800);
    const none = async (when: string) => {
      await page.drawn();
      assert.deepEqual(await outlined(page), [], when);
    };
    const shows = (what: string) =>
      until(`the outline of ${what}`, async () =>
        (await outlined(page)).some((name) => name.startsWith(what)),
      );

    await openChat(page, 'Astronauta Pipoca');
    await none('a chat opened with a click');
    // The keyboard is in the list again, which has a chosen row.
    await filter(page, 'Tudo');
    await none('a click in the list');
    await page.click('textbox', 'Mensagem');
    await page.type('oi');
    // In the text, it moves only the caret.
    await page.press('ArrowLeft');
    await none('what is typed in the text box');
    await clickBeside(page);
    await page.press('PageUp');
    await none('a click on the messages, and scrolling them');
    // The app gives this box the keyboard.
    await page.click('button', 'Buscar na conversa');
    await page.type('a');
    await none('a box that the app chose');

    await page.press('Tab');
    await until('an outline', async () => (await outlined(page)).length > 0);
    await page.click('button', /^Filtro: /);
    await page.find('menuitemradio', 'Tudo');
    await none('a click after the keyboard');
    await page.press('Escape');
    await page.gone('menuitemradio', 'Tudo');
    await page.press('ArrowDown');
    await shows('row active');
    await clickBeside(page);
    await none('another click');

    // To the messages, which show it too.
    await page.run(() =>
      document.querySelector<HTMLElement>('.conversation .area')!.focus(),
    );
    await none('the messages, when the app gives them the keyboard');
    await page.press('ArrowDown');
    await shows('area');
  },
);
