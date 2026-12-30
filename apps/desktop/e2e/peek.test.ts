import assert from 'node:assert/strict';
import { chooseAccount, findChat, openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const club = /^Clube do Balão/;
const dona = /^Dona Marmota/;

/** What the card beside the list says, or null when there is none. */
const card = (page: Page): Promise<string | null> =>
  page.run(
    () =>
      document.querySelector<HTMLElement>('.peeked:not(.leaving)')?.innerText ??
      null,
  );
const shows = (page: Page, words: string) =>
  until(`the card with "${words}"`, async () =>
    (await card(page))?.includes(words),
  );
const goes = (page: Page) =>
  until('the card to go', async () => (await card(page)) === null);
/** Longer than the mouse has to rest, so that what should not open would show. */
async function staysShut(page: Page): Promise<void> {
  await page.run(() => new Promise<void>((done) => setTimeout(done, 1500)));
  assert.equal(await card(page), null);
}

scenario(
  'a chat is looked at from the list, in its account, and nothing is read, sent or brought by it',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    await first.receive('Clube', 'Quem leva a corda?');
    const page = await world.open();
    await page.resize(1200, 900);
    await chooseAccount(page, 'Todas as contas');
    const hers = new RegExp(`^Vera dos Dois Balcões .*${second.name}\\b`);
    await page.hover(await findChat(page, hers));
    await shows(page, 'Oi, oficina!');
    assert.doesNotMatch((await card(page))!, /livraria/);
    // Beside the list, whose rows and buttons stay free.
    assert.equal(
      await page.run(() => {
        const [card, list] = ['.peeked', '.list'].map((name) =>
          document.querySelector(name)!.getBoundingClientRect(),
        );
        return card!.left >= list!.right && card!.right <= innerWidth;
      }),
      true,
    );
    await page.hover(await findChat(page, club));
    await shows(page, 'Quem leva a corda?');

    // With the mouse on it, it stays and goes on.
    await page.hover(
      await page.run(
        () => document.querySelector('.peeked') as unknown as never,
      ),
    );
    await first.receive('Clube', 'Eu levo');
    await shows(page, 'Eu levo');
    for (const account of world.accounts) {
      assert.deepEqual([account.seen, account.actions], [[], []]);
      const asked = new Set(account.commands.map(({ command }) => command));
      // The last one is what an open conversation reads.
      for (const command of ['download', 'pinned-messages'])
        assert.equal(asked.has(command), false, command);
    }
    const fresh = await page.run(
      (row) => (row as unknown as HTMLElement).classList.contains('fresh'),
      await findChat(page, club),
    );
    assert.equal(fresh, true);

    // A click on it is one on the row: now it is open, and read.
    await page.run(() =>
      document.querySelector<HTMLElement>('.peeked')!.click(),
    );
    await page.find('region', 'Clube do Balão');
    await goes(page);
    await until('the mark', () => first.seen.length === 1);
  },
);

scenario(
  'the space bar looks at a chat, and what the person does next closes it',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Clube', 'Quem leva a corda?');
    await account.receive('Dona', 'Venta muito hoje');
    const page = await world.open();
    await page.resize(1200, 900);
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    // Both wait for an answer, after a pinned one.
    const active = () =>
      page.run(
        () => document.querySelector<HTMLElement>('.row.active')?.innerText,
      );
    const to = async (name: string) => {
      for (let steps = 0; steps < 9; steps++) {
        if ((await active())?.includes(name)) return;
        await page.press('ArrowDown');
      }
      assert.fail(`the arrows did not get to ${name}`);
    };
    await to('Dona Marmota');
    assert.equal(await card(page), null);
    await page.press(' ');
    await shows(page, 'Venta muito hoje');
    await page.press('ArrowDown');
    await until('another chat in the card', async () => {
      const words = await card(page);
      return words !== null && !words.includes('Venta muito hoje');
    });
    await page.press('Escape');
    await goes(page);
    // The keyboard is still in the list.
    await page.press(' ');
    await until('the card again', async () => (await card(page)) !== null);
    await page.press(' ');
    await goes(page);

    // The mouse: a menu, the wheel and the chat that is open.
    await page.hover(await findChat(page, club));
    await shows(page, 'Quem leva a corda?');
    await page.rightClick(await findChat(page, club));
    await page.find('menuitem', 'Fixar conversa');
    await goes(page);
    await staysShut(page);
    await page.press('Escape');
    await page.hover(await findChat(page, dona));
    await shows(page, 'Venta muito hoje');
    await page.wheel(await findChat(page, dona), 200);
    await goes(page);
    await openChat(page, 'Dona Marmota');
    await page.hover(await findChat(page, club));
    await shows(page, 'Quem leva a corda?');
    await page.hover(await findChat(page, dona));
    await goes(page);
    await staysShut(page);

    // With the list alone there is no place out of it. A window of the driver that changes of size
    // loses the keyboard, and without it nothing opens at any size.
    await page.resize(800, 900);
    await page.run(() => {
      document.hasFocus = () => true;
    });
    await page.hover(await findChat(page, club));
    await shows(page, 'Quem leva a corda?');
    await page.resize(480, 900);
    await goes(page);
    await page.click('button', 'Voltar');
    await page.hover(await findChat(page, club));
    await staysShut(page);
  },
);

scenario('rows that move under a mouse at rest open nothing', async (world) => {
  const [account] = world.accounts;
  const page = await world.open();
  await openChat(page, 'Capitão Cenoura');
  // Its row goes to the top, and another one comes under the mouse.
  await account.receive('Capitão', 'Vamos?');
  await until('another chat under the mouse', () =>
    page.run(() => {
      const row = document.querySelector('#chats .row:hover');
      return row !== null && !row.textContent.includes('Capitão Cenoura');
    }),
  );
  await staysShut(page);
});
