import assert from 'node:assert/strict';
import {
  draft,
  openChat,
  search,
  seesLast,
  seesMessage,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario(
  'the bar of a chat opens who it is, and a group says how many it has only with a connection',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Baronesa Abacate');
    await page.click('button', 'Baronesa Abacate');
    const person = await page.find('region', 'Dados do contato');
    await page.see('+1 202 555-0102', person);
    await page.see('Só respondo depois do chá', person);
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');

    await openChat(page, 'Clube do Balão');
    await page.click('button', 'Clube do Balão');
    await page.see('12 membros', await page.find('region', 'Dados do grupo'));
    await page.click('button', 'Fechar painel');
    await account.order('offline');
    await page.see('sem conexão com o WhatsApp');
    await page.click('button', 'Clube do Balão');
    await page.see('não se sabe quantos membros tem');
  },
);

scenario(
  'a search in a chat finds only what is in it, and goes to the message',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(1300, 800);
    await account.receive('Capitão', 'O farol azul apagou');
    for (let count = 0; count < 130; count++)
      await account.receive('Capitão', 'Outro assunto');
    await account.receive('Dona', 'O farol verde acendeu');
    await openChat(page, 'Capitão Cenoura');
    await seesLast(page, 'Outro assunto');
    await page.type('Rascunho');
    // Also over the other panel: what is typed is a search, never a message.
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await page.click('button', 'Buscar na conversa');
    const panel = await page.find('region', 'Buscar na conversa');
    await page.type('FAROL azul');
    await page.click('button', /O farol azul apagou/, panel);
    await seesMessage(page, 'O farol azul apagou');
    assert.equal(await page.sees('O farol verde', panel), false);
    assert.equal(await draft(page), 'Rascunho');

    // What is no longer on screen takes no keys, whatever covers it.
    await page.click('button', 'Fechar painel');
    await page.type(' novo');
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await page.run(() => document.querySelector('textarea')!.focus());
    await page.resize(900, 800);
    await page.type('x');
    await page.click('button', 'Fechar painel');
    await page.resize(1300, 800);
    await page.type('s');
    assert.equal(await draft(page), 'Rascunho novos');
    await page.click('button', 'Buscar na conversa');
    await page.type('Outro assunto');

    // Without room for both, the message is what stays.
    await page.resize(900, 800);
    await page.click(
      'button',
      /Outro assunto/,
      await page.find('region', 'Buscar na conversa'),
    );
    await page.gone('region', 'Buscar na conversa');
    await seesMessage(page, 'Outro assunto');

    // Nor when the message is chosen in the list.
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await search(page, 'O farol azul');
    await page.click('option', /O farol azul apagou/);
    await page.gone('region', 'Dados do contato');
    await seesMessage(page, 'O farol azul apagou');
    await page.type('k');
    assert.equal(await draft(page), 'Rascunho novosk');
  },
);

scenario(
  'closing a panel that covers the conversation brings it back, and its box',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    const box = 'Mensagem';
    let written = '';
    // The second is the smallest window.
    for (const [width, height] of [
      [960, 640],
      [480, 320],
    ] as const) {
      await page.resize(width, height);
      for (const close of ['Escape', 'the button']) {
        await page.click('button', 'Buscar na conversa');
        await page.type('hoje');
        await page.gone('textbox', box);
        if (close === 'Escape') await page.press('Escape');
        else await page.click('button', 'Fechar painel');
        await page.gone('region', 'Buscar na conversa');
        await page.find('textbox', box);
        await page.find('region', 'Clube do Balão');
        await page.type('k');
        written += 'k';
        assert.equal(await draft(page), written);
      }
    }
  },
);
