import assert from 'node:assert/strict';
import {
  lastRow,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Element } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'a reaction leaves once, for the message of its menu',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    const bubble = await page.run(
      () =>
        [...document.querySelectorAll('[data-key] .bubble')].at(
          -1,
        ) as unknown as Element,
    );
    await page.rightClick(bubble);
    // What comes meanwhile does not take the place of the message.
    await account.receive('Capitão', 'Esqueça');
    await seesLast(page, 'Esqueça');
    assert.deepEqual(account.actions, []);
    await page.click('menuitemradio', 'Reagir com 👍');
    await until('the reaction in its bubble, no longer on its way', () =>
      page.run(
        (bubble) =>
          (bubble as unknown as HTMLElement).querySelector(
            '[aria-label="Reações"]',
          )?.textContent === '👍' &&
          !document.querySelector('[aria-label="Reação a caminho"]'),
        bubble,
      ),
    );
    assert.deepEqual(
      account.actions.map(({ command, jid, emoji }) => [command, jid, emoji]),
      [['react', '12025550103@s.whatsapp.net', '👍']],
    );
    assert.deepEqual(other.actions, []);
  },
  { actions: ['react'] },
);

scenario(
  'a chat is not marked read when something arrives with its menu open',
  async (world) => {
    const page = await world.open();
    // Tall enough for the chat without scrolling: what arrives takes it to the top of the list.
    await page.resize(960, 900);
    const [account] = world.accounts;
    const openMenu = async () =>
      page.rightClick(await page.find('option', /^Dona Marmota/));
    await openMenu();
    await page.find('menuitem', 'Marcar como lida');
    await account.receive('Dona', 'Espere');
    await page.see('Espere');
    await page.click('menuitem', 'Marcar como lida');
    await page.see('“Dona Marmota” como lida: chegou mensagem nova.');

    // With the message on screen, the person can.
    await openMenu();
    await page.click('menuitem', 'Marcar como lida');
    await page.see('Conversa marcada como lida');
    const [first, second, ...more] = account.actions;
    assert.deepEqual(more, []);
    assert.ok(first!.ifLatestIncoming);
    assert.notEqual(first!.ifLatestIncoming, second!.ifLatestIncoming);
    assert.notEqual(first!.key, second!.key);
  },
  { actions: ['mark-read'] },
);

scenario(
  'a message is deleted only after the question, for everyone or for the account',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Não era para você');
    await seesLast(page, 'Não era para você');
    await page.click('textbox', 'Mensagem');
    await page.type('Mandei errado');
    await page.press('Enter');
    await seesLast(page, 'Mandei errado');
    await until('the message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.tick === 'Entregue';
    });
    const ask = async (text: string) => {
      await page.rightClick(await wordsOf(page, text));
      await page.click('menuitem', 'Apagar');
      await page.see('Deseja apagar a mensagem?');
    };
    const deletions = () =>
      account.actions
        .filter(({ command }) => command === 'delete')
        .map((command) => [command.jid, command.for]);

    // Enter answers the question, and its answer is to do nothing.
    await ask('Mandei errado');
    await page.press('Enter');
    await page.gone('button', 'Cancelar');
    const release = account.holdAnswersTo('delete');
    await ask('Mandei errado');
    await page.click('button', 'Apagar para todos');
    await page.see('Apagando…');
    release();
    await seesLast(page, 'Mensagem apagada');
    const chat = '12025550103@s.whatsapp.net';
    assert.deepEqual(deletions(), [[chat, 'everyone']]);

    // What another person wrote goes only from here, and leaves no trace.
    await ask('Não era para você');
    assert.deepEqual(await page.all('button', 'Apagar para todos'), []);
    await page.click('button', 'Apagar para mim');
    const hers = await page.find('region', 'Mensagens');
    await until(
      'the message to go',
      async () => !(await page.sees('Não era para você', hers)),
    );
    assert.deepEqual(deletions(), [
      [chat, 'everyone'],
      [chat, 'me'],
    ]);

    // Several chosen in the bar go together, after one question.
    await account.receive('Capitão', 'Primeira das duas');
    await account.receive('Capitão', 'Segunda das duas');
    await seesLast(page, 'Segunda das duas');
    await page.rightClick(await wordsOf(page, 'Segunda das duas'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', /^Selecionar: Primeira das/);
    await page.see('2 selecionadas');
    await page.click('button', 'Apagar');
    await page.see('Deseja apagar as mensagens?');
    await page.click('button', 'Cancelar');
    await page.see('2 selecionadas');
    assert.equal(deletions().length, 2);
    await page.click('button', 'Apagar');
    await page.click('button', 'Apagar para mim');
    await until('both to go', async () => !(await page.sees('das duas', hers)));
    await page.see('2 mensagens apagadas para mim');
    await page.gone('button', 'Cancelar a seleção');
    assert.deepEqual(deletions().slice(2), [
      [chat, 'me'],
      [chat, 'me'],
    ]);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send', 'delete'] },
);

scenario(
  'the bar leaves out what is being deleted, and closing is held between two deletions',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    for (const text of ['Uma', 'Duas', 'Três']) {
      await account.receive('Capitão', text);
      await seesLast(page, text);
    }
    const deletions = () =>
      account.actions.filter(({ command }) => command === 'delete').length;

    // The app also hears of it from the journal, and would read the messages again.
    const answer = account.holdAnswersTo(
      ({ command }) => command === 'delete' || command === 'messages',
    );
    await page.rightClick(await wordsOf(page, 'Uma'));
    await page.click('menuitem', 'Apagar');
    await page.click('button', 'Apagar para mim');
    await page.see('Apagando…');
    await page.rightClick(await wordsOf(page, 'Duas'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', /^Selecionar: Uma/);
    await page.see('Nem todas podem ser apagadas.');
    answer();
    // Gone from the chat, it is no longer one of the chosen.
    await page.see('1 selecionada');
    await page.click('checkbox', /^Selecionar: Três/);
    await page.see('2 selecionadas');

    await page.click('button', 'Apagar');
    await page.see('Deseja apagar as mensagens?');
    // Between the two there is no action on its way, only one that waits.
    const read = account.holdAnswersTo('messages');
    await page.click('button', 'Apagar para mim');
    await until(
      'the first to have its answer',
      () =>
        deletions() === 2 &&
        !account.pending.some(({ command }) => command === 'delete'),
    );
    await world.pressClose();
    await page.see('Feche de novo para sair assim mesmo.');
    assert.equal(deletions(), 2);
    read();
    await page.see('2 mensagens apagadas para mim');
    assert.equal(deletions(), 3);
  },
  { actions: ['delete'] },
);
