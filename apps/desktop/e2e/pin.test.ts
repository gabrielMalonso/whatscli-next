import assert from 'node:assert/strict';
import type { Account } from './support/account.ts';
import {
  findChat,
  chooseAccount,
  inConversation,
  openChat,
  search,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

async function choose(page: Page, chat: string, item: string): Promise<void> {
  await page.rightClick(await findChat(page, new RegExp(`^${chat}`)));
  await page.click('menuitem', item);
}

/**
 * The first rows of the list, from the top. Until it knows its new height, as after a new size of
 * the window, the list draws only some of them.
 */
const top = (page: Page, count: number) =>
  until(`${count} rows`, async () => {
    // Looking for a chat can have scrolled it.
    await page.run(() => {
      document.querySelector('#chats')!.scrollTop = 0;
    });
    await page.drawn();
    const rows = await page.run(
      (count) =>
        [...document.querySelectorAll('[role=option] .title')]
          .slice(0, count)
          .map((title) => title.textContent),
      count,
    );
    return rows.length === count && rows;
  });
const stands = (page: Page, names: string[]) =>
  until(`${names.join(', ')} at the top`, async () => {
    const now = await top(page, names.length);
    return names.every((name, index) => now[index] === name);
  });
const pins = (account: Account) =>
  account.actions.map(({ command, value }) => [command, value]);

scenario(
  'pinned chats stay at the top, a fourth is refused, and an unpin can be undone',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account, other] = world.accounts;
    await choose(page, 'Dona Marmota', 'Fixar conversa');
    await page.see('Conversa fixada');
    await stands(page, ['Dona Marmota', 'Astronauta Pipoca']);
    await choose(page, 'Capitão Cenoura', 'Fixar conversa');
    await stands(page, ['Capitão Cenoura', 'Dona Marmota']);
    await findChat(page, /^Capitão Cenoura .*Fixada/);

    // A new message, in one of them or in another chat, moves none.
    await account.receive('Dona', 'Cheguei');
    await account.receive('Clube', 'Reunião hoje');
    await page.see('Reunião hoje');
    await stands(page, [
      'Capitão Cenoura',
      'Dona Marmota',
      'Astronauta Pipoca',
    ]);

    await choose(page, 'Clube do Balão', 'Fixar conversa');
    await stands(page, ['Clube do Balão', 'Capitão Cenoura', 'Dona Marmota']);
    await choose(page, 'Astronauta Pipoca', 'Fixar conversa');
    await page.see('Você pode fixar até 3 conversas.');
    await page.press('Escape');
    await page.gone('dialog', /./);
    await stands(page, ['Clube do Balão', 'Capitão Cenoura', 'Dona Marmota']);

    await choose(page, 'Capitão Cenoura', 'Desafixar conversa');
    await page.see('Conversa desafixada');
    await stands(page, ['Clube do Balão', 'Dona Marmota']);
    await page.click('button', 'Desfazer');
    await stands(page, ['Capitão Cenoura', 'Clube do Balão', 'Dona Marmota']);
    assert.deepEqual(pins(account), [
      ['pin', true],
      ['pin', true],
      ['pin', true],
      ['pin', true],
      ['pin', false],
      ['pin', true],
    ]);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['pin'] },
);

scenario(
  'in the list of all accounts, the pinned chats of each stand together at the top',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    await chooseAccount(page, 'Todas as contas');
    const vera = 'Vera dos Dois Balcões';
    await choose(page, `${vera} .*${first.name}\\b`, 'Fixar conversa');
    await page.see(`${first.name}: Conversa fixada`);
    await choose(page, `${vera} .*${second.name}\\b`, 'Fixar conversa');
    await page.see(`${second.name}: Conversa fixada`);
    await first.receive('Astronauta', 'Reunião hoje');
    await page.see('Reunião hoje');
    await stands(page, [vera, vera, 'Astronauta Pipoca']);
    const whose = await page.run(() =>
      [...document.querySelectorAll('[role=option]')]
        .slice(0, 2)
        .map((row) => row.querySelector('.whose bdi')!.textContent),
    );
    assert.deepEqual(whose, [second.name, first.name]);
    assert.deepEqual(
      [pins(first), pins(second)],
      [[['pin', true]], [['pin', true]]],
    );
  },
  { actions: ['pin'] },
);

scenario(
  'a message is pinned at the top of its chat, and the fifth takes the place of the oldest',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const texts = ['Primeiro', 'Segundo', 'Terceiro', 'Quarto', 'Quinto'];
    for (const text of texts) {
      await account.receive('Capitão', text);
      await seesLast(page, text);
    }
    const lines = () =>
      page.run(
        () =>
          document
            .querySelector<HTMLElement>(
              '[role=region][aria-label="Mensagens"]',
            )!
            .innerText.split('Você fixou uma mensagem.').length,
      );
    const pin = async (text: string, button = 'Fixar') => {
      const before = await lines();
      await page.rightClick(await wordsOf(page, text));
      await page.click('menuitem', 'Fixar');
      await page.click('button', button, await page.find('dialog', /./));
      await page.gone('dialog', /./);
      await page.see('Mensagem fixada');
      // That can be of the pin before. The line of this one moves the messages, and a click that
      // comes with it would be on the next one.
      await until('the line of the pin', async () => (await lines()) > before);
      await page.drawn();
    };
    // A pin does not move the chat.
    await account.receive('Clube', 'Reunião hoje');
    await page.see('Reunião hoje');
    const order = await top(page, 3);
    await pin('Primeiro');
    await page.find('button', /Primeiro$/);
    // Its place is over the messages, also under two other notices.
    const fits = await page.run(() => {
      const notices = [1, 2].map(() => document.createElement('div'));
      for (const notice of notices) {
        notice.className = 'strip';
        notice.textContent = 'Aviso';
      }
      document.querySelector('.conversation > header')!.after(...notices);
      const edges = ['.pinned', '.history', '.composer'].map((name) =>
        document.querySelector(name)!.getBoundingClientRect(),
      );
      for (const notice of notices) notice.remove();
      const [bar, history, box] = edges as [DOMRect, DOMRect, DOMRect];
      return (
        bar.bottom <= history.top &&
        history.bottom <= box.top &&
        box.bottom <= window.innerHeight
      );
    });
    assert.ok(fits);
    for (const text of texts.slice(1, 4)) await pin(text);
    await page.find('button', /Quarto 1 de 4$/);

    await page.rightClick(await wordsOf(page, 'Quinto'));
    await page.click('menuitem', 'Fixar');
    await page.see('Esta será desafixada: “Primeiro”');
    await page.click('button', 'Cancelar');
    await page.gone('dialog', /./);
    await pin('Quinto', 'Substituir');
    await page.find('button', /Quinto 1 de 4$/);
    await page.click('button', /Quinto 1 de 4$/);
    await page.find('button', /Quarto 2 de 4$/);

    await page.click('button', 'Abrir menu da mensagem fixada');
    await page.find('menuitem', 'Ir para a mensagem');
    await page.click('menuitem', 'Desafixar');
    await page.see('Mensagem desafixada');
    await page.find('button', /1 de 3$/);
    assert.deepEqual(
      account.actions.map(({ command, value, duration }) => [
        command,
        value,
        duration,
      ]),
      [
        ...texts.slice(0, 4).map(() => ['pin-message', true, '7d']),
        ['pin-message', false, undefined],
        ['pin-message', true, '7d'],
        ['pin-message', false, undefined],
      ],
    );
    assert.deepEqual(await top(page, 3), order);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['pin-message'] },
);

scenario(
  'a message pinned in a chat shows on its row and inside it, and the chat keeps its place',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account, other] = world.accounts;
    const before = await top(page, 6);
    await account.order('pinned Clube');
    await account.order('pin Capitão');
    const club =
      /^Clube do Balão \d\d:\d\d .*Baronesa Abacate fixou uma mensagem\./;
    const captain = /^Capitão Cenoura \d\d:\d\d .*Você fixou uma mensagem\./;
    await findChat(page, club);
    await findChat(page, captain);
    assert.deepEqual(await top(page, 6), before);

    await openChat(page, 'Capitão Cenoura');
    await seesLast(page, 'Você fixou uma mensagem.');
    const bar = 'Abrir menu da mensagem fixada';
    await page.find('button', bar);
    // An unpin says nothing; the notice of the pin stays, and the row says it until a newer message.
    await account.order('unpin Capitão');
    await account.receive('Capitão', 'cheguei');
    await seesLast(page, 'cheguei');
    await page.gone('option', captain);
    await page.gone('button', bar);
    const notices = await page.run(() =>
      [...document.querySelectorAll('.event')].map((line) => line.textContent),
    );
    assert.deepEqual(notices, ['Você fixou uma mensagem.']);

    await chooseAccount(page, 'Todas as contas');
    // Each account has a chat of that name, below the ones that wait.
    await search(page, 'Clube do Balão');
    await page.click('option', club);
    await inConversation(page, 'Clube do Balão');
    await seesLast(page, 'Baronesa Abacate fixou uma mensagem.');
    // What another person pinned is at the top too.
    await page.find('button', bar);
    assert.deepEqual([account.actions, other.actions], [[], []]);
  },
);
