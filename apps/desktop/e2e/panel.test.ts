import assert from 'node:assert/strict';
import {
  draft,
  newestOwn,
  openChat,
  search,
  seesLast,
  seesMessage,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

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

scenario(
  'a message of yours in a group says how many were seen to receive and read it',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    const panel = await page.find('region', 'Dados da mensagem');
    await page.see('Chegou sim, pode buscar quando quiser', panel);
    await page.see('Entregue a 3', panel);
    await account.order('seen');
    await page.see('Lida por 11', panel);
    await page.see('Entregue a 11', panel);
    // It is no longer known, which is not the same as nobody.
    await account.order('unsend');
    await page.see('Mensagem apagada', panel);
    assert.equal(await page.sees('receber', panel), false);
    await page.press('Escape');
    await page.gone('region', 'Dados da mensagem');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a message of yours to a person says when it was seen to arrive and be read, unless read receipts are off',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.order('seen');
    await openChat(page, 'Baronesa Abacate');
    const ticks = async (label: string) =>
      page
        .run(
          (row) =>
            [
              ...(row as HTMLElement).querySelectorAll('.meta [aria-label]'),
            ].map((icon) => icon.getAttribute('aria-label')),
          (await newestOwn(page)) as unknown,
        )
        .then((labels) => labels.includes(label));
    await until('the blue ticks', () => ticks('Lida'));
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    const panel = await page.find('region', 'Dados da mensagem');
    const says = (words: RegExp) =>
      until(String(words), async () =>
        words.test(
          await page.run(
            () =>
              document.querySelector<HTMLElement>('.panel')?.innerText ?? '',
          ),
        ),
      );
    await says(
      /Lida\s+(Hoje|Ontem) às \d\d:\d\d\s+Entregue\s+(Hoje|Ontem) às \d\d:\d\d/,
    );
    await account.order('reads-off');
    await says(/Lida\s+-\s+Entregue\s+(Hoje|Ontem) às \d\d:\d\d/);
    await page.see(
      'confirmações de leitura desta conta estão desligadas',
      panel,
    );
    await until('the gray ticks', () => ticks('Entregue'));
    // The setting is not about a voice message that was played.
    await openChat(page, 'Fada Panqueca');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    const voice = await page.find('region', 'Dados da mensagem');
    await page.see('Reproduzida', voice);
    await openChat(page, 'Baronesa Abacate');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    await page.see('confirmações de leitura desta conta estão desligadas');
    await account.order('reads-on');
    await says(/Lida\s+(Hoje|Ontem) às/);
    await until('the blue ticks again', () => ticks('Lida'));
    assert.deepEqual(account.actions, []);
  },
);
