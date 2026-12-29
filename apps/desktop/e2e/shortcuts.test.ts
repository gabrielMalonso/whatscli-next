import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  inConversation,
  openChat,
  filter,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The chats on screen, with the number that each one shows, or with none. */
const rows = (page: Page) =>
  page.run(() =>
    [...document.querySelectorAll('#chats [role=option]')].map((row) => ({
      title: row.querySelector('.title')!.textContent,
      number: row.querySelector('kbd')?.textContent ?? null,
    })),
  );
const titles = async (page: Page) =>
  (await rows(page)).map(({ title }) => title);
const numbers = async (page: Page) =>
  (await rows(page)).flatMap(({ number }) => number ?? []);

scenario(
  'the first chats open by their number, and Ctrl+Tab goes back',
  async (world) => {
    const [first, second] = world.accounts;
    const page = await world.open();
    // Once it is there, nothing has to scroll the list to find it, and the first chats stay drawn.
    await page.find('option', /^Dona Marmota/);
    await openChat(page, 'Dona Marmota');
    await page.type('Vou ver');
    const wanted = Array.from({ length: 9 }, (_, at) => `Ctrl+${at + 1}`);

    // Held, each of the first nine says its number, from the top.
    let letGo = await page.hold('Control');
    await until('the numbers', async () => (await numbers(page)).length > 0);
    const seen = await rows(page);
    assert.deepEqual(
      seen.slice(0, 9).map(({ number }) => number),
      wanted.slice(0, seen.length),
    );
    assert.ok(seen.slice(9).every(({ number }) => number === null));
    // Still held, one opens after the other, and the draft stays with its chat.
    await page.type('2');
    await inConversation(page, seen[1]!.title);
    await page.type('3');
    await inConversation(page, seen[2]!.title);
    assert.ok((await numbers(page)).length > 0);
    await letGo();
    await until('no numbers', async () => !(await numbers(page)).length);

    // Back, and back again.
    await page.press('Control', 'Tab');
    await inConversation(page, seen[1]!.title);
    await page.press('Control', 'Tab');
    await inConversation(page, seen[2]!.title);
    await openChat(page, 'Dona Marmota');
    assert.equal(await draft(page), 'Vou ver');
    await page.type(' isso');
    assert.equal(await draft(page), 'Vou ver isso');

    // The list counts as it is, also with a filter.
    await filter(page, 'Não lidas');
    await until('only unread chats', () =>
      page.run(() =>
        [...document.querySelectorAll('#chats [role=option]')].every((row) =>
          row.matches('.fresh'),
        ),
      ),
    );
    const at = (await titles(page)).findIndex(
      (title, index) => title !== seen[index]?.title,
    );
    assert.ok(at >= 0 && at < 9, 'the filter changes the order');
    const unread = (await titles(page))[at]!;
    await page.press('Control', String(at + 1));
    await inConversation(page, unread);

    // Nothing goes on behind a window or the settings.
    await page.press('Control', 'k');
    await page.find('dialog', 'Buscar conversas, mensagens e ações');
    await page.press('Control', '1');
    await page.press('Control', 'Tab');
    await page.press('Escape');
    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    await page.press('Control', '1');
    await page.press('Control', 'Tab');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    await inConversation(page, unread);

    // The chat before can be of another account, or no chat be on screen.
    await chooseAccount(page, second.name);
    await page.press('Control', 'Tab');
    await inConversation(page, unread);
    await chooseAccount(page, second.name);
    const [other] = await titles(page);
    await page.press('Control', '1');
    await inConversation(page, other!);
    await page.press('Control', 'Tab');
    await inConversation(page, unread);
    await page.find('button', new RegExp(`^${first.name}`));
    await chooseAccount(page, world.stopped);
    await page.see('neste computador');
    await page.press('Control', 'Tab');
    await inConversation(page, unread);

    // With one pane, the numbers are on the list and a chat takes its place.
    await page.resize(480, 640);
    await page.click('button', 'Voltar');
    letGo = await page.hold('Control');
    await until('the numbers', async () => (await numbers(page)).length > 0);
    await page.type(String(at + 1));
    await letGo();
    await inConversation(page, unread);
  },
);
