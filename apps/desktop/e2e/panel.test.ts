import assert from 'node:assert/strict';
import {
  draft,
  inConversation,
  newestOwn,
  openChat,
  search,
  searchChat,
  seesLast,
  seesMessage,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The card of the newest own message is over its bubble, by its end, and covers nothing of it. */
const isOverBubble = (page: Page, card: Element) =>
  until('the card over the bubble', async () =>
    page.run(
      (box, bubble) => {
        const over = (box as HTMLElement).getBoundingClientRect();
        const under = (bubble as HTMLElement).getBoundingClientRect();
        return (
          over.top >= 0 &&
          over.bottom <= under.top &&
          Math.abs(over.right - under.right) < 1
        );
      },
      card as unknown,
      (await newestOwn(page)) as unknown,
    ),
  );

scenario(
  'the bar of a chat opens who it is, and a group says who is in it only with a connection',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Baronesa Abacate');
    await page.click('button', 'Baronesa Abacate');
    const person = await page.find('region', 'Dados do contato');
    await page.see('+1 202 555-0102', person);
    await page.see('Só respondo depois do chá', person);
    // The keyboard goes there with it, so the keys scroll it.
    const inPanel = () =>
      page.run(() => !!document.activeElement!.closest('.panel .body'));
    assert.equal(await inPanel(), true);
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');

    await openChat(page, 'Clube do Balão');
    await page.click('button', 'Clube do Balão');
    const group = await page.find('region', 'Dados do grupo');
    await page.see('12 membros', group);
    await page.see('Encontros aos sábados', group);
    // A long description opens with a click.
    const rules = () =>
      page.run(() => {
        const text = document.querySelector('.panel .said-here > p')!;
        return text.clientHeight >= text.scrollHeight - 1;
      });
    assert.equal(await rules(), false);
    await page.click('button', 'Mais', group);
    await until('all of the description', rules);
    await page.click('button', 'Menos', group);
    await page.click('button', '12 membros', group);
    await page.find('region', '12 membros');
    // The account, the administrators, the names, a number, and nobody known.
    const members = await page.run(() =>
      [
        ...document
          .querySelector('ul[aria-label="12 membros"]')!
          .querySelectorAll('li'),
      ].map((row) =>
        [...row.querySelectorAll('bdi, small')]
          .map((part) => part.textContent)
          .join(' | '),
      ),
    );
    assert.deepEqual(members, [
      'Você',
      'Baronesa Abacate | Admin',
      'General Jujuba | Admin',
      'Astronauta Pipoca',
      'Capitão Cenoura',
      'Engenheiro Girassol',
      'Irmãs Tangerina',
      '~Pipa Vermelha | +1 202 555-0122',
      'Vera dos Dois Balcões',
      '+1 202 555-0121',
      '+1 202 555-0124',
      'Contato sem nome',
    ]);

    // A member has a chat here, or a number for a new one: see contact.test.ts.
    const backToGroup = async () =>
      page.click(
        'button',
        'Voltar',
        await page.find('region', 'Dados do contato'),
      );
    await page.click(
      'button',
      /^Baronesa Abacate/,
      await page.find('region', '12 membros'),
    );
    await page.see('Só respondo depois do chá');
    await page.find('button', 'Copiar número');
    await page.find('button', 'Conversar');
    await backToGroup();
    const search = await page.find('searchbox', 'Pesquisar membros');
    await page.run((box) => (box as unknown as HTMLElement).focus(), search);
    await page.find('button', /^Baronesa Abacate Admin/);
    await page.type('0124');
    await page.gone('button', /^Baronesa Abacate Admin/);
    await page.click('button', '+1 202 555-0124');
    await page.find('button', 'Conversar');
    await backToGroup();
    // The search is still there, and the keyboard on who was open.
    assert.equal(
      await page.run(() => document.activeElement!.textContent),
      '+1 202 555-0124',
    );
    assert.deepEqual(await page.all('button', /^Baronesa Abacate Admin/), []);
    // By LID, with a chat under the number that WhatsApp gives beside it.
    await page.run(
      (box) => (box as unknown as HTMLInputElement).select(),
      await page.find('searchbox', 'Pesquisar membros'),
    );
    // Without the search, the last ones are far down, and so is the place to go back to.
    await page.run(() => document.execCommand('delete'));
    const place = () =>
      page.run(() => document.querySelector('.panel .body')!.scrollTop);
    const pipa = await page.find('button', /^~Pipa Vermelha/);
    // The driver would scroll to it by itself, after the place was read.
    await page.run((button) => {
      (button as unknown as HTMLElement).scrollIntoView({ block: 'center' });
    }, pipa);
    const before = await place();
    assert.ok(before > 0);
    await page.clickOn(pipa);
    await backToGroup();
    assert.equal(await place(), before);
    await page.click('button', /^~Pipa Vermelha/);
    await page.click('button', 'Conversar');
    await inConversation(page, '~Pipa Vermelha');
    await page.gone('region', 'Dados do contato');
    await page.type('Oi');
    assert.equal(await draft(page), 'Oi');
    await openChat(page, 'Clube do Balão');
    await account.order('offline');
    await page.see('sem conexão com o WhatsApp');
    await page.click('button', 'Clube do Balão');
    await page.see('não se sabe quem está nele');

    // Back online, it asks again. What it knew before a failure may no longer be so.
    await account.order('online');
    await page.find('button', '12 membros');
    await account.order('offline');
    await page.see('sem conexão com o WhatsApp');
    await account.order('refuse');
    await account.order('online');
    await page.see('Não deu para saber quem está nele');
    await page.gone('button', '12 membros');
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await page.find('button', '12 membros');
  },
);

scenario(
  'a search in a chat finds only what is in it, and goes to the message',
  async (world) => {
    const [account] = world.accounts;
    // Before the window opens, so that no row moves under the click that opens the chat.
    await account.receive('Capitão', 'O farol azul apagou');
    for (let count = 0; count < 130; count++)
      await account.receive('Capitão', 'Outro assunto');
    await account.receive('Dona', 'O farol verde acendeu');
    const page = await world.open();
    await page.resize(1300, 800);
    await openChat(page, 'Capitão Cenoura');
    await seesLast(page, 'Outro assunto');
    await page.type('Rascunho');
    // Also over the other panel: what is typed is a search, never a message.
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await page.click(
      'button',
      'Buscar',
      await page.find('region', 'Dados do contato'),
    );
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
    await until('nothing left of the closed panels', () =>
      page.run(() => !document.querySelector('.leaving')),
    );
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
  'a message of yours in a group says who was seen to receive and read it',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    let card = await page.find('dialog', 'Dados da mensagem');
    const names = (list: string) =>
      page.run(
        (found, label) =>
          [
            ...(found as HTMLElement).querySelectorAll(
              `[aria-label="${label as string}"] bdi`,
            ),
          ].map((name) => name.textContent),
        card as unknown,
        list,
      );
    for (const name of ['Irmãs', 'Baronesa', '+1 202 555-0121'])
      await page.see(name, card);
    assert.deepEqual(await names('Lida por 1'), ['Irmãs Tangerina']);
    // Who read it is not named again.
    assert.deepEqual(await names('Só entregue a 2'), [
      'Baronesa Abacate',
      '+1 202 555-0121',
    ]);
    await account.order('seen');
    await page.see('Lida 11', card);
    assert.equal((await names('Lida por 11')).length, 11);
    // The group knows who some of them are, and says it as in its own page.
    await until('the names that only the group gives', async () => {
      const found = await names('Lida por 11');
      return ['~Pipa Vermelha', '+1 202 555-0124', 'Contato sem nome'].every(
        (name) => found.filter((one) => one === name).length === 1,
      );
    });
    // The card has the keyboard. The ticks open it too, and close it.
    await page.resize(1300, 480);
    await page.gone('dialog', 'Dados da mensagem');
    await page.click('textbox', 'Mensagem');
    const ticks = await page.find(
      'button',
      /^(Enviada|Entregue)$/,
      await newestOwn(page),
    );
    await page.clickOn(ticks);
    card = await page.find('dialog', 'Dados da mensagem');
    await page.clickOn(ticks);
    await page.gone('dialog', 'Dados da mensagem');
    await page.clickOn(ticks);
    card = await page.find('dialog', 'Dados da mensagem');
    await page.see('Contato sem nome', card);
    await isOverBubble(page, card);
    await page.press('End');
    await until('the end of the names', () =>
      page.run(
        (found) =>
          (found as HTMLElement).querySelector('.lines')!.scrollTop > 0,
        card as unknown,
      ),
    );
    assert.equal(await page.sees('ntregue', card), false);
    // An older runtime does not say who.
    await page.press('Escape');
    await account.order('older');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    card = await page.find('dialog', 'Dados da mensagem');
    await page.see('Entregue 11', card);
    assert.deepEqual(await names('Lida por 11'), []);
    await account.order('normal');
    // It is no longer known, which is not the same as nobody.
    await account.order('unsend');
    await page.gone('dialog', 'Dados da mensagem');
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
    // The ticks have it, with the keyboard as with the mouse. They take nothing from what is
    // written.
    await page.type('oi');
    const tick = await page.find('button', 'Lida', await newestOwn(page));
    await page.run((button) => {
      (button as unknown as HTMLElement).focus();
    }, tick);
    await page.press('Enter');
    await page.find('dialog', 'Dados da mensagem');
    await page.press('Escape');
    await page.gone('dialog', 'Dados da mensagem');
    await page.type('!');
    assert.equal(await draft(page), 'oi!');
    await page.clickOn(tick);
    const card = await page.find('dialog', 'Dados da mensagem');
    await isOverBubble(page, card);
    const says = (words: RegExp) =>
      until(String(words), async () =>
        words.test(
          await page.run(
            () =>
              document.querySelector<HTMLElement>('.menu.fate')?.innerText ??
              '',
          ),
        ),
      );
    await says(
      /Lida\s[^]*\d\d:\d\d\s+Entregue\s[^]*\d\d:\d\d\s+Enviada\s[^]*\d\d:\d\d/,
    );
    await account.order('reads-off');
    await says(/Lida\s+\?\s+Entregue\s[^]*\d\d:\d\d/);
    await until('the gray ticks', () => ticks('Entregue'));
    await account.order('reads-on');
    await says(/Lida\s+[^?]*\d\d:\d\d\s+Entregue/);
    await until('the blue ticks again', () => ticks('Lida'));
    // The setting is not about a voice message that was played.
    await account.order('reads-off');
    await says(/Lida\s+\?/);
    await page.press('Escape');
    await searchChat(page, 'Fada Panqueca');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    await says(/Ouvida\s[^]*\d\d:\d\d\s+Lida\s+\?/);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'what was sent in a chat is listed by kind, opens there, and leads to its message',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(1500, 900);
    const chat = 'Mostruário de Mensagens';
    await openChat(page, chat);
    await page.click('button', chat);
    await page.click(
      'button',
      'Mídia',
      await page.find('region', 'Dados do contato'),
    );
    const panel = await page.find('region', 'Mídia, links e docs');
    await page.click('button', /^Vídeo de/, panel);
    await page.find('dialog', 'Vídeo');
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
    // Its last photo is far above what the conversation shows.
    await page.click('button', /^Foto de/, panel);
    const viewer = await page.find('dialog', 'Foto');
    await page.click('button', 'Ver na conversa', viewer);
    await page.gone('dialog', 'Foto');

    await page.click('tab', 'Docs', panel);
    await page.see('PDF', panel);
    await page.find('button', /^Salvar /, panel);

    await page.click('tab', 'Links', panel);
    await page.see('https://exemplo.invalid/caminho', panel);
    await account.receive(chat, 'Olhe https://example.com/balao');
    await page.see('https://example.com/balao', panel);
    await page.click('link', 'https://example.com/balao', panel);
    await until('the browser', () => world.opened.length > 0);
    assert.deepEqual(world.opened, ['https://example.com/balao']);

    await account.receive(chat, 'Olhe https://example.com/barco');
    await page.see('https://example.com/barco', panel);

    // It would give every message as if it had a link.
    await account.order('older');
    await page.click('tab', 'Mídia', panel);
    await page.see('Atualize o runtime desta conta', panel);
    await account.order('normal');
    await page.click('button', 'Tentar de novo', panel);
    await page.find('button', /^Foto de/, panel);
    // Each card of the details leads to its own.
    const details = async () => {
      await page.click('button', 'Voltar', panel);
      return page.find('region', 'Dados do contato');
    };
    await page.click('button', /Documentos$/, await details());
    await page.see('PDF', await page.find('region', 'Mídia, links e docs'));
    await page.click(
      'button',
      'Voltar',
      await page.find('region', 'Mídia, links e docs'),
    );
    // And a photo of the card opens there.
    await page.click(
      'button',
      /^Vídeo de/,
      await page.find('region', 'Dados do contato'),
    );
    await page.find('dialog', 'Vídeo');
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a video of the list plays with the click that opens it, and has the keys',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const chat = 'Mostruário de Mensagens';
    await openChat(page, chat);
    await page.click('button', chat);
    await page.click(
      'button',
      'Mídia',
      await page.find('region', 'Dados do contato'),
    );
    const panel = await page.find('region', 'Mídia, links e docs');
    await page.find('button', /^Recado de vídeo de/, panel);
    // As in the conversation: WebKit starts alone only a player that was there at the click.
    await page.run(() =>
      addEventListener('click', () =>
        Object.assign(window, { atClick: document.querySelector('video') }),
      ),
    );
    // The WebM one, which plays without a decoder of H.264. It comes long after the click.
    const answer = account.holdAnswersTo('download');
    await page.click('button', /^Recado de vídeo de/, panel);
    const viewer = await page.find('dialog', 'Vídeo');
    await page.see('Carregando…', viewer);
    await until('the request', () => account.pending.length === 1);
    answer();
    const plays = (paused: boolean) =>
      page.run((paused) => {
        const { atClick } = window as unknown as { atClick: object | null };
        const video = document.querySelector('video');
        return (
          video !== null &&
          video === atClick &&
          video.paused === paused &&
          // Stopped at its very start, WebKit can say that it is at 0 again.
          (paused || video.currentTime > 0.5)
        );
      }, paused);
    await until('the video to play', () => plays(false));
    await page.type(' ');
    await until('the video to stop', () => plays(true));
    // Its own controls have the arrows, also when Tab went to them.
    await page.press('Tab');
    await page.press('ArrowRight');
    await page.drawn();
    assert.ok(await plays(true));
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
  },
);

scenario(
  'the details of a chat mute it, put it off and archive it, and take each one back',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(1400, 820);
    await openChat(page, 'Capitão Cenoura');
    await page.click('button', 'Capitão Cenoura');
    const panel = await page.find('region', 'Dados do contato');

    await page.click('button', 'Silenciar', panel);
    await page.click(
      'button',
      'Silenciar',
      await page.find('dialog', 'Silenciar notificações'),
    );
    await page.click('button', 'Mudo', panel);
    await page.find('button', 'Silenciar', panel);

    await page.click('button', 'Adiar', panel);
    // Esc closes the menu, and not the panel under it.
    await page.find('menuitem', /^Amanhã/);
    await page.press('Escape');
    await page.gone('menuitem', /^Amanhã/);
    await page.click('button', 'Adiar', panel);
    await page.click('menuitem', /^Amanhã/);
    await page.click('button', 'Até amanhã, 9:00', panel);
    await page.find('button', 'Adiar', panel);
    assert.deepEqual(account.actions, []);

    await page.click('button', 'Arquivar', panel);
    // An archived chat is not in the list, so there is nothing to put off.
    await page.find('button', 'Arquivada', panel);
    assert.deepEqual(await page.all('button', 'Adiar', panel), []);
    assert.equal(
      await page.run(() => document.activeElement?.textContent),
      'Arquivada',
    );
    await page.click('button', 'Arquivada', panel);
    await page.find('button', 'Arquivar', panel);
    await until('both to be asked', () => account.actions.length === 2);
    assert.deepEqual(
      account.actions.map(({ command, value }) => [command, value]),
      [
        ['archive', true],
        ['archive', false],
      ],
    );
  },
  { actions: ['archive'] },
);
