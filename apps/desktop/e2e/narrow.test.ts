import assert from 'node:assert/strict';
import {
  fits,
  openChat,
  position,
  scrollUp,
  seesLast,
  staysAt,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** Whether what these selectors find is drawn, whole in the window, and not one over another. */
const apart = (page: Page, ...selectors: string[]) =>
  page.run((selectors) => {
    const places = selectors.map((selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .find((element) => element.checkVisibility())
        ?.getBoundingClientRect(),
    );
    return places.every(
      (a, index) =>
        a &&
        a.width > 0 &&
        a.left >= 0 &&
        a.top >= 0 &&
        a.right <= innerWidth &&
        a.bottom <= innerHeight &&
        places
          .slice(index + 1)
          .every(
            (b) =>
              b &&
              (a.right <= b.left ||
                b.right <= a.left ||
                a.bottom <= b.top ||
                b.bottom <= a.top),
          ),
    );
  }, selectors);

scenario(
  'the smallest window shows the list or the conversation, whole, and goes from one to the other',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(480, 900);
    // What fits is told with the letters of the app, and not with those of the system.
    assert.deepEqual(
      await page.run(() =>
        Array.from(document.fonts, ({ family, status }) => [
          family.replaceAll('"', ''),
          status,
        ]),
      ),
      [['Hanken Grotesk', 'loaded']],
    );
    await fits(page);
    await openChat(page, 'Capitão Cenoura');
    await page.resize(480, 320);
    assert.deepEqual(await page.all('option', /./), []);
    await fits(page);
    assert.ok(
      await apart(
        page,
        '.back',
        '.conversation .avatar',
        '.conversation h2',
        'textarea',
      ),
      'the way back, the initials, the name and the text box are whole and apart',
    );
    // Far enough for the end to stay out of sight in the higher window too.
    for (let step = 0; step < 4; step++) await scrollUp(page, 200);
    const place = (await position(page))!;

    // The panel of the chat is over all of it, with its own button in the same corner.
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    assert.deepEqual(await page.all('button', 'Voltar'), []);
    await page.click('button', 'Fechar painel');
    await page.click('button', 'Voltar');
    await page.gone('region', 'Capitão Cenoura');
    await fits(page);
    // The list stays where the chat was found, which can be below its top.
    await page.run(() => {
      document.querySelector('#chats')!.scrollTop = 0;
    });
    // However long the name is.
    await page.run(() => {
      document.querySelector('.list h1')!.textContent = 'Livraria '.repeat(20);
    });
    await until('the top of the list and a chat, whole and apart', () =>
      apart(
        page,
        '.list h1',
        '.filter',
        '.list > header > button:nth-of-type(1)',
        '.list > header > button:nth-of-type(2)',
        '[role=option]',
      ),
    );
    await page.resize(480, 900);
    await openChat(page, 'Capitão Cenoura');
    await page.resize(480, 320);
    await staysAt(page, place);

    await account.receive('Capitão', 'Vamos?');
    await page.click('button', 'Novas mensagens');
    await seesLast(page, 'Vamos?');
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.find('menuitemradio', 'Reagir com 👍');
    assert.ok(await apart(page, '[role=menu]'), 'the menu is in the window');
    await page.press('Escape');
    await page.gone('menuitemradio', 'Reagir com 👍');

    // The way to the search does nothing behind a window, which would then close over the list.
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.click('menuitem', 'Apagar');
    await page.find('dialog', /./);
    await page.press('Control', 'k');
    await page.press('Escape');
    await page.gone('dialog', /./);
    await page.find('button', 'Voltar');
    assert.deepEqual(account.actions, []);
  },
);
