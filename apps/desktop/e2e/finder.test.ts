import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  fits,
  inConversation,
  openChat,
  seesMessage,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const name = 'Buscar conversas, mensagens e ações';
const vera = 'Vera dos Dois Balcões';

async function openFinder(page: Page) {
  await page.press('Control', 'k');
  return page.find('dialog', name);
}

/** Waits for what Enter does. No action is chosen until the messages are searched too. */
const chosen = (page: Page, label: string) =>
  until(`"${label}" to be chosen`, () =>
    page.run(
      (label) =>
        document
          .querySelector('.finder [aria-selected=true]')
          ?.textContent.trim() === label,
      label,
    ),
  );

scenario(
  'the search window finds chats and messages, and gives the keyboard back with the draft',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Dona', 'O bilhete azul ficou na gaveta');
    for (let count = 60; count--;)
      await account.receive('Dona', 'Outro assunto');
    const page = await world.open();
    await openChat(page, 'Dona Marmota');
    await page.type('Vou ver');

    // The newest chats, and Esc does nothing.
    let window = await openFinder(page);
    await page.find('option', /^Dona Marmota/, window);
    await page.press('ArrowDown');
    await page.press('Escape');
    await page.gone('dialog', name);
    await page.type(' isso');
    assert.equal(await draft(page), 'Vou ver isso');
    // The same keys close it too, and so does a click outside.
    await openFinder(page);
    await page.press('Control', 'k');
    await page.gone('dialog', name);
    await openFinder(page);
    await page.clickAt(20, 20);
    await page.gone('dialog', name);
    await page.type('!');
    assert.equal(await draft(page), 'Vou ver isso!');

    window = await openFinder(page);
    await page.type('capitao');
    await page.find('option', /^Capitão Cenoura/, window);
    // What ends an accent chooses nothing.
    assert.equal(await page.endAccent('Enter'), false);
    await page.press('Enter');
    await inConversation(page, 'Capitão Cenoura');
    assert.equal(await draft(page), '');

    await page.resize(480, 640);
    window = await openFinder(page);
    await page.type('bilhete azul');
    await page.find('option', /^Dona Marmota O bilhete azul/, window);
    await fits(page);
    await page.press('Enter');
    await inConversation(page, 'Dona Marmota');
    await seesMessage(page, 'O bilhete azul ficou na gaveta');
    assert.equal(await draft(page), 'Vou ver isso!');

    // An archived chat is in no list of the window, and its actions are still there.
    window = await openFinder(page);
    await page.type('nuvem');
    await page.click('option', /^Senhora Nuvem/, window);
    await inConversation(page, 'Senhora Nuvem');
    window = await openFinder(page);
    await page.find('option', 'Desarquivar', window);
    await page.press('Escape');

    // More than fits is said, and all of it is in the list.
    window = await openFinder(page);
    await page.type('assunto');
    await page.see('Há mais', window);
    await page.click('button', 'Ver todos os resultados na lista');
    await page.gone('dialog', name);
    await page.find('option', /^Dona Marmota .*Outro assunto/);

    window = await openFinder(page);
    await page.type('nada tem isto');
    await page.see('Nada encontrado', window);
    // It starts empty the next time.
    await page.press('Escape');
    window = await openFinder(page);
    await page.see('Recentes', window);
  },
);

scenario(
  'the search window acts only on the open chat, in its account',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    const page = await world.open();
    await chooseAccount(page, 'Todas as contas');
    let window = await openFinder(page);
    // An account that does not answer is named, and the others go on.
    await page.see(`${world.stopped}: Desconectada`, window);
    await page.type('oi, oficina');
    await page.click(
      'option',
      new RegExp(`^${vera} Oi, oficina! .*${second.name}$`),
      window,
    );
    await inConversation(page, vera);

    await openFinder(page);
    await page.type('marcar como lida');
    await chosen(page, 'Marcar como lida');
    await page.press('Enter');
    await page.see(`${second.name}: Conversa marcada como lida`);
    assert.deepEqual(
      second.actions.map(({ command, value }) => [command, value]),
      [['mark-read', true]],
    );
    assert.deepEqual(first.actions, []);

    // What was just archived can come back the same way.
    await openFinder(page);
    await page.type('arquivar');
    await chosen(page, 'Arquivar');
    await page.press('Enter');
    await page.see(`${second.name}: Conversa arquivada`);
    window = await openFinder(page);
    await page.click('option', 'Desarquivar', window);
    await page.see(`${second.name}: Conversa desarquivada`);
    assert.deepEqual(
      second.actions.slice(1).map(({ command, value }) => [command, value]),
      [
        ['archive', true],
        ['archive', false],
      ],
    );

    // Asks for how long, as from the menu.
    window = await openFinder(page);
    await page.click('option', 'Silenciar notificações', window);
    await page.find('dialog', 'Silenciar notificações');
    await page.press('Escape');
    await page.gone('dialog', 'Silenciar notificações');

    window = await openFinder(page);
    await page.click('option', 'Configurações', window);
    await page.find('dialog', 'Configurações');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');

    // An account without a runtime has no list, and the way out of it is still there.
    window = await openFinder(page);
    await page.click('option', world.stopped, window);
    await page.gone('dialog', name);
    await openFinder(page);
    await page.type(first.name);
    await chosen(page, first.name);
    await page.press('Enter');
    await page.find('option', new RegExp(`^${vera}`));
    // Another account searches only its own.
    window = await openFinder(page);
    await page.type('oi, ');
    await page.find('option', /Oi, livraria!/, window);
    assert.equal(await page.sees('Oi, oficina!', window), false);
    await until('the keyboard in the search', () =>
      page.run(
        () => document.activeElement?.getAttribute('role') === 'combobox',
      ),
    );
  },
  { actions: ['mark-read', 'archive'] },
);

scenario(
  'the scrollbar of the list is not drawn over a window or a menu',
  async (world) => {
    const page = await world.open();
    await page.resize(1000, 700);
    /** What the bar changes on its own column, inside this element. */
    const bar = async (over: string) => {
      const box = await page.run((over) => {
        const list = document.querySelector('.rows')!.getBoundingClientRect();
        const { top, bottom } = document
          .querySelector(over)!
          .getBoundingClientRect();
        // Clear of the corners.
        return [
          Math.floor(list.right) - 7,
          Math.ceil(Math.max(top, list.top)) + 20,
          Math.floor(list.right),
          Math.floor(Math.min(bottom, list.bottom)) - 20,
        ] as [number, number, number, number];
      }, over);
      const shot = async (hidden: boolean) => {
        // It shows only for a moment after a scroll.
        await until('the bar of the list', () =>
          page.run((hidden) => {
            const rows = document.querySelector('.rows')!;
            rows.dispatchEvent(new Event('scroll'));
            const bar = rows.parentElement!.querySelector<HTMLElement>(
              ':scope > scroll-bar',
            );
            if (bar) bar.style.visibility = hidden ? 'hidden' : '';
            return !!bar && getComputedStyle(bar).opacity === '1';
          }, hidden),
        );
        await page.drawn();
        return page.screenshot();
      };
      const shown = await shot(false);
      return page.changed(shown, await shot(true), box);
    };
    assert.ok((await bar('.rows')) > 0, 'the list has a bar');
    const window = await openFinder(page);
    // Its rows do not change any more.
    await page.find('option', /^Capitão Cenoura/, window);
    assert.equal(await bar('.finder'), 0);
    await page.press('Escape');
    await page.gone('dialog', name);
    // By the end of the row, so that the menu goes past the bar, but not on its buttons: the
    // driver sends a click of the left button with that of the right one, which no mouse does.
    await page.rightClick(
      await page.run(
        () => document.querySelector('.row .wait') as unknown as Element,
      ),
    );
    await page.find('menuitem', 'Arquivar');
    assert.equal(await bar('.menu'), 0);
  },
);
