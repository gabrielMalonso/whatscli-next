import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { chooseAccount, findChat, search } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The buttons of a row under the mouse, which leave its clock in sight. */
async function hasButtons(
  page: Page,
  name: RegExp,
  clock: string,
): Promise<void> {
  await page.hover(await findChat(page, name));
  await until('the buttons beside the clock', async () =>
    page.run(
      (row, clock) => {
        const element = row as unknown as HTMLElement;
        const mark = element.querySelector(`[aria-label="${clock}"]`);
        const buttons = [...element.querySelectorAll('.acts button')];
        if (!mark?.checkVisibility() || buttons.length !== 4) return false;
        const { top, left, right, height } = mark.getBoundingClientRect();
        // Nothing lies over any part of it.
        for (const x of [left + 1, right - 1])
          if (
            !document.elementFromPoint(x, top + height / 2)?.closest('.marks')
          )
            return false;
        return buttons.every(
          (button) =>
            getComputedStyle(button).visibility === 'visible' &&
            button.getBoundingClientRect().bottom <= top + 1,
        );
      },
      await findChat(page, name),
      clock,
    ),
  );
}

scenario(
  'a chat is put off in this app alone, comes back when asked or when the person writes, and is found meanwhile',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(960, 900);
    const choose = async (...items: (string | RegExp)[]) => {
      await page.rightClick(await findChat(page, /^Dona Marmota/));
      for (const item of items) await page.click('menuitem', item);
    };
    const kept = () =>
      (
        JSON.parse(readFileSync(world.snoozed, 'utf8')) as {
          snoozed: { account: string; jids: string[]; until: number }[];
        }
      ).snoozed;
    const away = /^Adiadas 1$/;

    // Only what has a time to come, with its hour.
    await choose('Adiar', /^Amanhã, 9:00$/);
    await page.see('Adiada: amanhã, 9:00');
    await page.gone('option', /^Dona Marmota/);
    const [snooze, ...others] = kept();
    assert.deepEqual(others, []);
    assert.equal(new Date(snooze!.until).getHours(), 9);
    assert.equal(statSync(world.snoozed).mode & 0o777, 0o600);
    assert.ok(!/Marmota/.test(readFileSync(world.snoozed, 'utf8')));

    await page.click('button', 'Desfazer');
    await findChat(page, /^Dona Marmota/);
    await page.gone('button', away);

    // Open, it says when each one comes back.
    await choose('Adiar', /^Daqui a 1 hora/);
    await page.gone('option', /^Dona Marmota/);
    await page.click('button', away);
    await page.find(
      'option',
      /^Dona Marmota .*Adiada/,
      await page.find('group', 'Adiadas'),
    );
    await hasButtons(page, /^Dona Marmota/, 'Adiada');
    // The word stands over the row until it goes.
    await page.gone('button', 'Desfazer');
    await choose('Trazer de volta');
    await page.see('Conversa de volta');
    await page.gone('button', away);
    assert.deepEqual(kept(), []);

    // The buttons of a row go below the bar, like the row.
    await choose('Adiar', /^Amanhã/);
    // Closed, it leaves more of the list.
    await page.click('button', away);
    await page.gone('group', 'Adiadas');
    await page.resize(960, 480);
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    await until('a chat reached further down', async () => {
      await page.press('ArrowDown');
      return page.run(
        () => document.querySelector('.away')!.parentElement!.scrollTop > 100,
      );
    });
    const over = await page.run(() => {
      const bar = document.querySelector('.away > button')!;
      const buttons = document.querySelector('.reached > .acts')!;
      const middle = (element: Element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { x: (left + right) / 2, y: (top + bottom) / 2 };
      };
      bar.closest('.away')!.parentElement!.scrollTop +=
        middle(buttons).y - middle(bar).y;
      const { x, y } = middle(buttons);
      return {
        apart: Math.abs(y - middle(bar).y),
        bar: !!document.elementFromPoint(x, y)?.closest('.away'),
      };
    });
    assert.ok(over.apart < 2, 'the buttons are where the bar is');
    assert.ok(over.bar, 'the bar is over them');
    await page.resize(960, 900);

    // It is found meanwhile, and in the list of all the accounts it is away too.
    await search(page, 'marmota');
    await findChat(page, /^Dona Marmota .*Adiada/);
    await page.press('Escape');
    await chooseAccount(page, 'Todas as contas');
    await page.find('button', away);

    await account.receive('Dona', 'Voltei antes');
    await page.find(
      'option',
      /^Dona Marmota .*Voltei antes/,
      await page.find('group', 'Esperando você'),
    );
    await page.gone('button', away);
    // No runtime heard of it.
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);
