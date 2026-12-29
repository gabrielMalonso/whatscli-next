import assert from 'node:assert/strict';
import type { Account } from './support/account.ts';
import { chooseAccount, filter, findChat } from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const dona = 'Dona Marmota';
type Move = { what: 'left' | 'came'; ms: number };

/** Clicks a button of the row of a chat, which shows under the mouse. */
async function press(page: Page, chat: string, label: string): Promise<void> {
  const click = async () => {
    // A pointer that does not move is over nothing new, also when a row comes under it.
    await page.hover(await page.find('button', 'Configurações'));
    const row = await findChat(page, new RegExp(`^${chat}`));
    await page.hover(row);
    const button = await page.run(
      (row, label) =>
        [...(row as unknown as HTMLElement).querySelectorAll('button')].find(
          (button) => button.title === label && button.checkVisibility(),
        ) as unknown as Element | null,
      row,
      label,
    );
    if (button) await page.clickOn(button);
    return button !== null;
  };
  // It fades in, and cannot be clicked before.
  const early = /stale element|no such element|not interactable/;
  await until(`the button ${label}`, click, undefined, early);
}

/** Writes down each time that a chat leaves the list or comes to it, from the last click on. */
const follow = (page: Page, chat: string): Promise<void> =>
  page.run((chat) => {
    const moves: Move[] = [];
    let [clicked, was] = [0, true];
    addEventListener('click', () => (clicked = performance.now()), true);
    new MutationObserver(() => {
      const titles = document.querySelectorAll('#chats .title');
      // The picture of one that leaves is not the chat.
      const is = [...titles].some(
        (title) => title.textContent === chat && !title.closest('.gone'),
      );
      if (is === was) return;
      was = is;
      const ms = performance.now() - clicked;
      moves.push({ what: is ? 'came' : 'left', ms });
    }).observe(document.body, { childList: true, subtree: true });
    Object.assign(window, { moves });
  }, chat);
const movesOf = (page: Page): Promise<Move[]> =>
  page.run(() => (window as unknown as { moves: Move[] }).moves);
const orderOf = async (page: Page) =>
  (await movesOf(page)).map(({ what }) => what);

const problems = (page: Page) =>
  page.run(() =>
    [
      ...document.querySelectorAll(
        '.toast > :is([data-kind=error], [data-kind=warning]) p',
      ),
    ].map((one) => one.textContent),
  );
const done = (account: Account) =>
  account.actions.map(({ command, value }) => [command, value]);

scenario(
  'a chat leaves the list with the click, stays out while WhatsApp takes it, and an undo brings it back in the middle',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account] = world.accounts;
    await findChat(page, new RegExp(`^${dona}`));
    await follow(page, dona);
    await account.order('slow 2');
    await press(page, dona, 'Arquivar');
    await page.see('Conversa arquivada');
    const [first] = await movesOf(page);
    assert.equal(first?.what, 'left');
    assert.ok(first.ms < 500, `it took ${first.ms} ms`);
    await until('the archive', () => account.actions.length === 1);
    await account.ended(account.actions[0]!);
    // Something later, which every list reads.
    await account.receive('Clube', 'Depois de tudo');
    await page.see('Depois de tudo');
    assert.deepEqual(await orderOf(page), ['left']);
    assert.deepEqual(await problems(page), []);

    await filter(page, 'Arquivadas');
    await press(page, dona, 'Desarquivar');
    await page.gone('option', new RegExp(`^${dona}`));
    // At once, over the first one.
    await page.click('button', 'Desfazer');
    await findChat(page, new RegExp(`^${dona}`));
    await until('all three', () => account.actions.length === 3);
    await account.ended(account.actions[2]!);
    await account.receive('Clube', 'E mais tarde');
    await filter(page, 'Tudo');
    await page.see('E mais tarde');
    assert.deepEqual(await page.all('option', new RegExp(`^${dona}`)), []);
    assert.deepEqual(await problems(page), []);
    assert.deepEqual(done(account), [
      ['archive', true],
      ['archive', false],
      ['archive', true],
    ]);
  },
  { actions: ['archive'] },
);

scenario(
  'a chat that was not archived comes back and says why, and one with a new message at once',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account] = world.accounts;
    await findChat(page, new RegExp(`^${dona}`));
    await follow(page, dona);
    await account.order('refuse-later 1');
    await press(page, dona, 'Arquivar');
    await page.see('Conversa arquivada');
    await page.see(`Não deu para arquivar “${dona}”: o WhatsApp recusou.`);
    await findChat(page, new RegExp(`^${dona}`));
    assert.deepEqual(await orderOf(page), ['left', 'came']);
    await page.click('button', 'Fechar');

    await account.order('slow 4');
    await press(page, dona, 'Arquivar');
    await page.gone('option', new RegExp(`^${dona}`));
    await account.receive('Dona', 'Espere por mim');
    // Before the runtime gives up, which still has to try.
    await page.see('Espere por mim');
    await page.see(`“${dona}” voltou: chegou mensagem nova.`);
    const before = account.commands.length;
    await until('the end of the change', () =>
      account.commands
        .slice(before)
        .some(({ command }) => command === 'request'),
    );
    await account.receive('Clube', 'Depois de tudo');
    await page.see('Depois de tudo');
    assert.deepEqual(await orderOf(page), ['left', 'came', 'left', 'came']);
    assert.equal((await problems(page)).length, 1);
    assert.equal(done(account).length, 2);
  },
  { actions: ['archive'] },
);

scenario(
  'a chat with an old message that never got its content is archived, and with an older runtime it says why not',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account] = world.accounts;
    const chat = 'Mostruário de Mensagens';
    await press(page, chat, 'Arquivar');
    await page.see('Conversa arquivada');
    await page.click('button', 'Desfazer');
    await findChat(page, new RegExp(`^${chat}`));
    await until('the undo', () => account.actions.length === 2);
    await account.ended(account.actions[1]!);
    assert.deepEqual(await problems(page), []);

    await account.order('older');
    await press(page, chat, 'Arquivar');
    await page.see(
      `Não deu para arquivar “${chat}”: uma mensagem recebida ainda está sem conteúdo. Espere ela chegar.`,
    );
    await findChat(page, new RegExp(`^${chat}`));
    assert.equal((await problems(page)).length, 1);
    assert.deepEqual(done(account), [
      ['archive', true],
      ['archive', false],
      ['archive', true],
    ]);
  },
  { actions: ['archive'] },
);

scenario(
  'with a runtime from before the queue everything is on screen at once too, also in the list of all accounts',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account] = world.accounts;
    // The other account has someone of the same name.
    const hers = `${dona} .*${account.name}\\b`;
    await account.order('no-queue');
    await account.order('slow 2');
    await chooseAccount(page, 'Todas as contas');
    /** What the bar says of the account. */
    const count = () =>
      page.run(
        (name) =>
          Number(
            /(\d+) conversas? não lidas?/.exec(
              [...document.querySelectorAll('.account')]
                .find((button) =>
                  button.getAttribute('title')?.startsWith(name),
                )!
                .getAttribute('title')!,
            )?.[1],
          ) || null,
        account.name,
      );
    const pinned = new RegExp(`^(?=.*Fixada)${hers}`);
    const before = await until('the count', count);
    const release = account.holdAnswersTo('mark-read');
    await press(page, hers, 'Marcar como lida');
    await page.see(`${account.name}: Marcada como lida`);
    assert.equal(await count(), before - 1);
    // They go one after the other, and neither the screen nor the person waits.
    await press(page, hers, 'Abrir menu da conversa');
    await page.click('menuitem', 'Fixar conversa');
    await page.see(`${account.name}: Conversa fixada`);
    await findChat(page, pinned);
    assert.deepEqual(done(account), [['mark-read', true]]);
    release();
    await until('the pin', () => account.actions.length === 2);
    await account.receive('Astronauta', 'Depois de tudo');
    await page.see('Depois de tudo');
    await findChat(page, pinned);
    assert.deepEqual(done(account), [
      ['mark-read', true],
      ['pin', true],
    ]);
    assert.deepEqual(await problems(page), []);
  },
  { actions: ['mark-read', 'pin'] },
);
