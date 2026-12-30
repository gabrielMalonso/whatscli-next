import assert from 'node:assert/strict';
import {
  chooseAccount,
  inConversation,
  openChat,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The numbers of the accounts, from the start of the bar. */
const inBar = (page: Page): Promise<string[]> =>
  page.run(() =>
    [...document.querySelectorAll<HTMLElement>('.accounts [data-account]')].map(
      (one) => one.dataset.account!,
    ),
  );

/** The middle of an account in the bar, once nothing there moves. */
const middleOf = (page: Page, number: string) =>
  until('the bar to be still', () =>
    page.run((number) => {
      const bar = document.querySelector('.accounts')!;
      if (bar.getAnimations({ subtree: true }).length) return null;
      const { left, width, top, height } = bar
        .querySelector(`[data-account="${number}"]`)!
        .getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    }, number),
  );

scenario(
  'the accounts of the bar are dragged to another order, which stays',
  async (world) => {
    const page = await world.open();
    const [one, two] = world.accounts;
    const [first, second] = [one, two].map(({ number }) =>
      number.replace('+', ''),
    ) as [string, string];
    const third = '12025550199';
    const listed = () =>
      world.listed.map(({ expectAccount }) =>
        String(expectAccount).replace('+', ''),
      );
    const kept = (wanted: string[]) =>
      until('the order to be kept', () =>
        Promise.resolve(listed().join() === wanted.join()),
      );
    /** Up to where it would be let go. */
    const drag = async (from: string, to: string) => {
      const [start, end] = [
        await middleOf(page, from),
        await middleOf(page, to),
      ];
      await page.point(start, 'down');
      await page.point({ x: start.x + 9, y: start.y + 3 });
      await page.point({ x: end.x + 2, y: end.y + 9 });
      await page.drawn();
      return end;
    };
    await page.find('button', new RegExp(`^${two.name}, Conectada`));
    // Nobody chose this account: it is on screen because it is the first.
    await openChat(page, 'Clube do Balão');
    const before = world.listed;

    // Given up with Esc, and let go away from the bar. Neither is a click on it.
    let over = await drag(second, first);
    await page.press('Escape');
    await page.point(over, 'up');
    over = await drag(second, first);
    await page.point({ x: over.x, y: over.y + 400 });
    await page.drawn();
    await page.point({ x: over.x, y: over.y + 400 }, 'up');
    assert.deepEqual(await inBar(page), [first, second, third]);
    await inConversation(page, 'Clube do Balão');

    // One that is off goes too, and what is on screen stays.
    const asked = two.commands.length;
    await page.point(await drag(third, first), 'up');
    assert.deepEqual(await inBar(page), [third, first, second]);
    await kept([third, first, second]);
    assert.deepEqual(world.listed, [before[2], before[0], before[1]]);
    await inConversation(page, 'Clube do Balão');
    assert.equal(
      two.commands.slice(asked).some(({ command }) => command === 'status'),
      false,
      'the account was not connected again',
    );

    // A click is still one, and then the keyboard moves that account.
    await chooseAccount(page, two.name);
    await page.find('option', /^Dona Marmota/);
    await page.run((number) => {
      document
        .querySelector<HTMLElement>(`.accounts [data-account="${number}"]`)!
        .focus();
    }, second);
    await page.press('Alt', 'ArrowLeft');
    await page.press('Alt', 'ArrowLeft');
    await page.press('Alt', 'ArrowLeft');
    await page.press('Alt', 'ArrowRight');
    assert.deepEqual(await inBar(page), [third, second, first]);
    assert.deepEqual(
      await page.run(() => [
        (document.activeElement as HTMLElement).dataset.account,
        document.querySelector('.accounts [role=status]')!.textContent,
      ]),
      [second, `${two.name}, lugar 2 de 3`],
    );
    await kept([third, second, first]);

    const again = await world.reopen();
    await again.find('button', new RegExp(`^${one.name}, Conectada`));
    assert.deepEqual(await inBar(again), [third, second, first]);
    await again.click('button', 'Configurações');
    await again.click('button', 'Contas');
    assert.deepEqual(
      await again.run(() =>
        [...document.querySelectorAll('.settings .known bdi')].map(
          (name) => name.textContent,
        ),
      ),
      [world.stopped, two.name, one.name],
    );
  },
);
