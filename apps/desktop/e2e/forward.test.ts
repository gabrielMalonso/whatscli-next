import assert from 'node:assert/strict';
import type { Account } from './support/account.ts';
import {
  chooseAccount,
  draft,
  fits,
  history,
  inConversation,
  openChat,
  searchChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const title = 'Encaminhar mensagem para';
const capitao = '12025550103@s.whatsapp.net';
const marmota = '12025550104@s.whatsapp.net';

/** Opens the window from the menu of the message with this text. */
async function forward(page: Page, text: string) {
  await page.rightClick(await wordsOf(page, text));
  await page.click('menuitem', 'Encaminhar');
  await page.see('1 selecionada');
  await page.click('button', 'Encaminhar');
  return page.find('dialog', title);
}

const actions = (account: Account) =>
  account.actions.map(({ command, jid, text }) => [command, jid, text]);

scenario(
  'a message goes to the chosen chats, each once, with the text after it',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'O mapa está na gaveta');
    await seesLast(page, 'O mapa está na gaveta');

    // Closed without sending: nothing leaves.
    let dialog = await forward(page, 'O mapa está na gaveta');
    await page.click('checkbox', /^Dona Marmota/, dialog);
    await page.press('Escape');
    await page.gone('dialog', title);
    // The choice is still there, until Escape ends it too.
    await page.see('1 selecionada');
    await page.press('Escape');
    await page.find('textbox', 'Mensagem');
    assert.deepEqual(account.actions, []);

    dialog = await forward(page, 'O mapa está na gaveta');
    // The search has the keyboard, and what was chosen stays chosen.
    await page.type('marmota');
    // The arrow that ends an accent does not leave the search.
    assert.equal(await page.endAccent('ArrowDown'), false);
    await page.click('checkbox', /^Dona Marmota/, dialog);
    await page.click('textbox', 'Pesquisar conversas', dialog);
    await page.press('Control', 'a');
    await page.type('capitao');
    await page.click('checkbox', /^Capitão Cenoura/, dialog);
    await page.see('Dona Marmota, Capitão Cenoura', dialog);
    await page.click('textbox', 'Adicione uma mensagem', dialog);
    await page.type('veja isto');
    assert.deepEqual(account.actions, []);
    await page.press('Enter');
    await page.gone('dialog', title);
    await page.see('Encaminhada para Dona Marmota, Capitão Cenoura');
    assert.deepEqual(actions(account), [
      ['forward', marmota, undefined],
      ['send', marmota, 'veja isto'],
      ['forward', capitao, undefined],
      ['send', capitao, 'veja isto'],
    ]);
    const sources = account.actions
      .filter(({ command }) => command === 'forward')
      .map(({ source }) => source as { jid: string });
    assert.deepEqual(sources[0], sources[1]);
    assert.equal(sources[0]!.jid, capitao);
    await seesLast(page, 'veja isto');
    assert.deepEqual(other.actions, []);
  },
  { actions: ['forward', 'send'] },
);

scenario(
  'at most five chats can be chosen, also in a narrow window',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Para todos');
    await seesLast(page, 'Para todos');
    await page.resize(480, 640);
    const dialog = await forward(page, 'Para todos');
    const boxes = await page.all('checkbox', /./, dialog);
    assert.ok(boxes.length > 6);
    for (const box of boxes.slice(0, 5)) await page.clickOn(box);
    await page.see('Até 5 conversas por vez.', dialog);
    const free = () =>
      page.run(
        () =>
          document.querySelectorAll('dialog [type=checkbox]:enabled').length,
      );
    assert.equal(await free(), 5);
    await fits(page);
    await page.clickOn(boxes[0]!);
    await until('room for another', async () => (await free()) > 5);
  },
);

scenario(
  'a lost answer is asked about and never sent again, and a refusal says why',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Só uma vez');
    await seesLast(page, 'Só uma vez');
    const toMarmota = async () => {
      const dialog = await forward(page, 'Só uma vez');
      await page.click('checkbox', /^Dona Marmota/, dialog);
      await page.click('button', 'Enviar', dialog);
    };
    await account.order('uncertain');
    account.loseAnswerTo('forward');
    await toMarmota();
    const unconfirmed = 'Sem confirmação ao encaminhar para “Dona Marmota”.';
    await page.see(unconfirmed);
    const { key } = account.actions[0]!;
    await until('the app to ask about it', () =>
      account.commands.some(
        (item) => item.command === 'request' && item.key === key,
      ),
    );
    await account.receive('Capitão', 'Chegou?');
    await seesLast(page, 'Chegou?');
    await page.see(unconfirmed);
    assert.equal(account.actions.length, 1);

    await account.order('refuse');
    await toMarmota();
    await page.see('Não encaminhada para “Dona Marmota”:');
    assert.equal(account.actions.length, 2);
    assert.notEqual(account.actions[1]!.key, key);
  },
  { actions: ['forward'] },
);

scenario('what cannot be forwarded does not offer it', async (world) => {
  const page = await world.open();
  await openChat(page, 'Mostruário de Mensagens');
  const offered = async (kind: string) => {
    const bubble = await until(`the ${kind}`, () =>
      page.run((kind) => {
        const row = [
          ...document.querySelectorAll(
            '[role=region][aria-label="Mensagens"] [data-key]',
          ),
        ].find((row) => (row as HTMLElement).innerText.includes(kind));
        return (row?.querySelector('.bubble') ?? null) as never;
      }, kind),
    );
    await page.rightClick(bubble);
    await page.find('menuitemradio', /👍/);
    const found = await page.all('menuitem', 'Encaminhar');
    await page.press('Escape');
    return found.length > 0;
  };
  assert.equal(await offered('Várias reações'), true);
  // Beside another it can be chosen, but then nothing is forwarded.
  await page.rightClick(await wordsOf(page, 'Várias reações'));
  await page.click('menuitem', 'Encaminhar');
  await page.click('checkbox', 'Selecionar: Contato');
  await page.see('2 selecionadas Nem todas podem ser encaminhadas.');
  assert.equal(
    await page.run(
      () =>
        document.querySelector<HTMLButtonElement>(
          'button[aria-label="Encaminhar"]',
        )!.disabled,
    ),
    true,
  );
  await page.press('Escape');
  await page.find('textbox', 'Mensagem');
  assert.equal(await offered('Robô Limonada'), false);
});

scenario(
  'in the list of all accounts, a message goes only to chats of its own account',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    await chooseAccount(page, 'Todas as contas');
    await page.click(
      'option',
      new RegExp(`^Vera dos Dois Balcões .*${second.name}\\b`),
    );
    await inConversation(page, 'Vera dos Dois Balcões');
    await seesLast(page, 'Oi, oficina!');
    const dialog = await forward(page, 'Oi, oficina!');
    await page.see(second.name, dialog);
    await page.type('vera');
    await until(
      'one Vera',
      async () => (await page.all('checkbox', /./, dialog)).length === 1,
    );
    await page.click('checkbox', /^Vera/, dialog);
    await page.click('button', 'Enviar', dialog);
    await page.see(`${second.name}: Encaminhada para Vera dos Dois Balcões`);
    assert.deepEqual(actions(second), [
      ['forward', '12025550190@s.whatsapp.net', undefined],
    ]);
    assert.deepEqual(first.actions, []);
  },
  { actions: ['forward'] },
);

scenario(
  'several messages go in the order of the conversation, not in that of the clicks',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    for (const text of ['Primeira', 'Segunda', 'Terceira']) {
      await account.receive('Capitão', text);
      await seesLast(page, text);
    }
    await page.type('rascunho');
    await page.rightClick(await wordsOf(page, 'Terceira'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', 'Selecionar: Segunda');
    await page.click('checkbox', /^Selecionar: Primeira/);
    await page.see('3 selecionadas');
    await page.click('checkbox', 'Selecionar: Segunda');
    await page.see('2 selecionadas');
    await fits(page);
    // The button to the end is over the messages, and choosing leaves it so.
    await page.wheel(await history(page), -900);
    await page.click('button', /^Mais recentes/);
    await seesLast(page, 'Terceira');
    assert.ok(await page.sees('2 selecionadas'));
    await page.click('button', 'Encaminhar');
    const dialog = await page.find('dialog', 'Encaminhar mensagens para');
    await page.click('checkbox', /^Dona Marmota/, dialog);
    await page.click('button', 'Enviar', dialog);
    await page.see('2 encaminhadas para Dona Marmota');
    assert.deepEqual(actions(account), [
      ['forward', marmota, undefined],
      ['forward', marmota, undefined],
    ]);
    await openChat(page, 'Dona Marmota');
    await seesLast(page, 'Terceira');
    // What was being written came back with the text box.
    await searchChat(page, 'Capitão Cenoura');
    await until('the draft', async () => (await draft(page)) === 'rascunho');
  },
  { actions: ['forward'] },
);

scenario(
  'closing is held while a chat still waits for its message, also between two actions',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Para duas');
    await seesLast(page, 'Para duas');
    const dialog = await forward(page, 'Para duas');
    await page.click('checkbox', /^Dona Marmota/, dialog);
    await page.click('checkbox', /^Clube do Balão/, dialog);
    // The first has no answer, and until the app hears what came of it no action is on its way.
    account.loseAnswerTo('forward');
    const answer = account.holdAnswersTo('request');
    await page.click('button', 'Enviar', dialog);
    await until('the question about the first', () =>
      account.commands.some(({ command }) => command === 'request'),
    );
    assert.equal(account.actions.length, 1);
    await world.pressClose();
    await page.see('Feche de novo para sair assim mesmo.');
    answer();
    await until('the second', () => account.actions.length === 2);
    await page.see('Encaminhada para Clube do Balão');
  },
  { actions: ['forward'] },
);
