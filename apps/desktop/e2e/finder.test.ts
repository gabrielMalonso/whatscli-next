import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  finder as name,
  fits,
  inConversation,
  openChat,
  search,
  seesMessage,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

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

    window = await search(page, 'capitao');
    await page.find('option', /^Capitão Cenoura/, window);
    // What ends an accent chooses nothing.
    assert.equal(await page.endAccent('Enter'), false);
    await page.press('Enter');
    await inConversation(page, 'Capitão Cenoura');
    assert.equal(await draft(page), '');

    await page.resize(480, 640);
    window = await search(page, 'bilhete azul');
    await page.find('option', /^Dona Marmota O bilhete azul/, window);
    await fits(page);
    await page.press('Enter');
    await inConversation(page, 'Dona Marmota');
    await seesMessage(page, 'O bilhete azul ficou na gaveta');
    assert.equal(await draft(page), 'Vou ver isso!');

    // An archived chat is in no list of the window, and its actions are still there.
    window = await search(page, 'nuvem');
    await page.click('option', /^Senhora Nuvem/, window);
    await inConversation(page, 'Senhora Nuvem');
    window = await openFinder(page);
    await page.find('option', 'Desarquivar', window);
    await page.press('Escape');

    // The button of the list does the same. More than fits is one row away, and then comes as it
    // is scrolled, without what is after it going too far to reach.
    await page.resize(960, 640);
    await page.click('button', 'Buscar');
    window = await page.find('dialog', name);
    await page.type('assunto');
    const found = () =>
      page.run(
        () =>
          document.querySelectorAll(
            'dialog.finder [aria-label=Mensagens] .avatar',
          ).length,
      );
    await page.click('option', 'Mais mensagens', window);
    await until('more messages', async () => (await found()) > 20);
    await until('all of them', async () => {
      await page.press('ArrowDown');
      return (await found()) === 60;
    });
    assert.deepEqual(await page.all('option', 'Mais mensagens', window), []);
    // The next one of the same search is where the last one was, also for a fast key.
    const place = () =>
      page.run(
        () =>
          document.querySelector('.finder [aria-selected=true]')?.id ?? null,
      );
    const before = await place();
    await page.press('Enter');
    await inConversation(page, 'Dona Marmota');
    await page.press('Control', 'k');
    await page.press('ArrowDown');
    await until('the search again', async () => (await found()) === 60);
    await until('its place', async () => (await place()) === before);
    await page.press('Escape');
    await page.gone('dialog', name);
    await openChat(page, 'Capitão Cenoura');

    window = await search(page, 'nada tem isto');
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

    // Seen on screen, it was read by then.
    await until('the mark', () => second.seen.length === 1);
    await search(page, 'marcar como');
    await chosen(page, 'Marcar como não lida');
    await page.press('Enter');
    await page.see(`${second.name}: Marcada como não lida`);
    assert.deepEqual(
      second.actions.map(({ command, value }) => [command, value]),
      [['mark-read', false]],
    );
    assert.deepEqual(first.actions, []);

    // What was just archived can come back the same way.
    await search(page, 'arquivar');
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
    await search(page, first.name);
    await chosen(page, first.name);
    await page.press('Enter');
    await page.find('option', new RegExp(`^${vera}`));
    // Another account searches only its own.
    window = await search(page, 'oi, ');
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

/** Nobody of the invented accounts has it. */
const stranger = '+1 202 555-0188';

scenario(
  'a number that was typed is shown as it was understood, and WhatsApp is asked only once it is chosen',
  async (world) => {
    const [account] = world.accounts;
    const page = await world.open();
    await openChat(page, 'Dona Marmota');
    await page.type('Vou ver');
    let window = await search(page, 'fala com o +1 (202) 555 0188, da escada');
    await page.find('option', stranger, window);
    await chosen(page, stranger);

    // What is not confirmed opens nothing.
    await account.order('refuse');
    await page.press('Enter');
    await page.see('O WhatsApp não confirmou este número.', window);
    await account.order('normal');

    // Closed before the answer, nothing opens.
    const release = account.holdAnswersTo('resolve');
    await page.press('Enter');
    await page.see('Procurando…', window);
    await until('the question', () => account.actions.length === 2);
    await page.press('Escape');
    await page.gone('dialog', name);
    release();
    await until('the answer', () => account.pending.length === 0);
    await page.drawn();
    await inConversation(page, 'Dona Marmota');
    assert.equal(await draft(page), 'Vou ver');

    // Two lines come as one, and all of it goes at once.
    window = await openFinder(page);
    await page.run(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text', 'Escada\n+1 202 555-0188');
      document.activeElement!.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await page.find('option', stranger, window);
    await page.press('Control', 'a');
    await page.press('Delete');
    await until('no number', async () => {
      return !(await page.all('option', stranger, window)).length;
    });
    await page.press('Escape');

    window = await search(page, stranger);
    await page.click('option', stranger, window);
    await page.gone('dialog', name);
    await page.find('region', stranger);
    await page.see('Diga oi');
    await page.type('oi');
    assert.equal(await draft(page), 'oi');
    assert.deepEqual(
      account.actions.map(({ command, phone }) => [command, phone]),
      Array.from({ length: 3 }, () => ['resolve', '+12025550188']),
    );
  },
  { actions: ['resolve'] },
);

scenario(
  'with all accounts, only the one that was chosen asks about a number',
  async (world) => {
    const [first, second] = world.accounts;
    const page = await world.open();
    await chooseAccount(page, 'Todas as contas');
    const window = await search(page, stranger);
    const group = await page.find('group', `Conversar com ${stranger}`, window);
    await page.find('option', first.name, group);
    await page.click('option', second.name, group);
    await page.find('region', stranger);
    await page.see('Diga oi');
    assert.deepEqual(first.actions, []);
    assert.deepEqual(
      second.actions.map(({ command, phone }) => [command, phone]),
      [['resolve', '+12025550188']],
    );
  },
  { actions: ['resolve'] },
);
