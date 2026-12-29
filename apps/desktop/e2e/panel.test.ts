import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  chooseAccount,
  draft,
  findChat,
  inConversation,
  newestOwn,
  openChat,
  search,
  searchChat,
  seesLast,
  seesMessage,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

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
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');

    await openChat(page, 'Clube do Balão');
    await page.click('button', 'Clube do Balão');
    const group = await page.find('region', 'Dados do grupo');
    await page.see('Grupo · 12 membros', group);
    await page.see('Encontros aos sábados', group);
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
      'Baronesa Abacate | Admin do grupo',
      'General Jujuba | Admin do grupo',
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

    // A member has a chat here, or it says that there is none.
    const backToGroup = async () =>
      page.click(
        'button',
        'Voltar',
        await page.find('region', 'Dados do contato'),
      );
    await page.click('button', /^Baronesa Abacate/, group);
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
    await page.see('Ainda não há conversa com este contato nesta conta.');
    await page.gone('button', 'Conversar');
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
    await page.see('não se sabe quantos membros tem');

    // Back online, it asks again. What it knew before a failure may no longer be so.
    await account.order('online');
    await page.see('Grupo · 12 membros');
    await account.order('offline');
    await page.see('sem conexão com o WhatsApp');
    await account.order('refuse');
    await account.order('online');
    await page.see('Não foi possível saber quantos membros tem');
    assert.equal(await page.sees('Admin do grupo'), false);
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await page.see('Grupo · 12 membros');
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
  'the search of a chat grows from its button, and closes with what it found and its color',
  async (world) => {
    const [{ name, number }] = world.accounts;
    writeFileSync(
      world.preferences,
      JSON.stringify({ colors: { [number.replace(/\D/g, '')]: 'pink' } }),
      { mode: 0o600 },
    );
    const page = await world.open();
    await page.resize(1300, 800);
    // Only the conversation has the color of its account there.
    await chooseAccount(page, 'Todas as contas');
    // The other account has a chat with this name too, of the same minute.
    await page.clickOn(
      await findChat(page, new RegExp(`^Clube do Balão.*${name}`)),
    );
    await inConversation(page, 'Clube do Balão');
    const button = await page.run(() => {
      const { left, top } = document
        .querySelector('.conversation .find')!
        .getBoundingClientRect();
      return { left, top };
    });
    await page.click('button', 'Buscar na conversa');
    await page.type('hoje');
    await until('what it found, at rest', () =>
      page.run(
        () =>
          document.querySelector('.panel .found > li') !== null &&
          document.getAnimations().length === 0,
      ),
    );
    const start = await page.run(() => {
      const search = document.querySelector<HTMLElement>('.panel > .search')!;
      const { left, top } = search.getBoundingClientRect();
      const { e, f } = new DOMMatrix(search.style.getPropertyValue('--there'));
      return { left: left + e, top: top + f };
    });
    for (const side of ['left', 'top'] as const)
      assert.ok(Math.abs(start[side] - button[side]) < 1, side);

    // The picture is there only for a moment.
    await page.run(() => {
      const own = (selector: string) =>
        getComputedStyle(document.querySelector(selector)!).getPropertyValue(
          '--main',
        );
      const main = own('.panel');
      new MutationObserver((_, observer) => {
        const found = document.querySelectorAll('.leaving .found > li');
        if (!found.length) return;
        observer.disconnect();
        document.body.dataset.left = JSON.stringify({
          still: [...found].every(
            (row) => getComputedStyle(row).animationName === 'none',
          ),
          color: own('.leaving') === main && main !== own('html'),
        });
      }).observe(document.body, { childList: true });
    });
    await page.click('button', 'Fechar painel');
    const left = () => page.run(() => document.body.dataset.left);
    await until('the picture', async () => (await left()) !== undefined);
    assert.deepEqual(JSON.parse((await left())!), { still: true, color: true });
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
    let panel = await page.find('region', 'Dados da mensagem');
    await page.see('Chegou sim, pode buscar quando quiser', panel);
    const names = async (list: string) => {
      await page.see(list, panel);
      return page.run(
        (found, label) =>
          [
            ...(found as HTMLElement).querySelectorAll(
              `[aria-label="${label as string}"] bdi`,
            ),
          ].map((name) => name.textContent),
        panel as unknown,
        list,
      );
    };
    for (const name of ['Irmãs', 'Baronesa', '+1 202 555-0121'])
      await page.see(name, panel);
    assert.deepEqual(await names('Lida por 1'), ['Irmãs Tangerina']);
    // Who read it is not named again.
    assert.deepEqual(await names('Entregue a mais 2'), [
      'Baronesa Abacate',
      '+1 202 555-0121',
    ]);
    await account.order('seen');
    await page.see('Lida por 11', panel);
    assert.equal((await names('Lida por 11')).length, 11);
    // The panel has the keyboard, also when it was open already.
    await page.resize(1300, 640);
    await page.click('textbox', 'Mensagem');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    await page.press('End');
    await until('the end of the names', () =>
      page.run(
        (found) => (found as HTMLElement).querySelector('.body')!.scrollTop > 0,
        panel as unknown,
      ),
    );
    assert.equal(await page.sees('Entregue', panel), false);
    // An older runtime does not say who.
    await page.press('Escape');
    await account.order('older');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    panel = await page.find('region', 'Dados da mensagem');
    await page.see('Entregue a 11', panel);
    assert.deepEqual(await names('Lida por 11'), []);
    await account.order('normal');
    // It is no longer known, which is not the same as nobody.
    await account.order('unsend');
    await page.see('Mensagem apagada', panel);
    assert.equal(await page.sees('receber', panel), false);
    await page.press('Escape');
    await page.gone('region', 'Dados da mensagem');
    await page.type('k');
    assert.equal(await draft(page), 'k');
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
    await account.order('reads-on');
    await says(/Lida\s+(Hoje|Ontem) às/);
    await until('the blue ticks again', () => ticks('Lida'));
    // The setting is not about a voice message that was played.
    await account.order('reads-off');
    await says(/Lida\s+-/);
    await page.click('button', 'Fechar painel');
    await searchChat(page, 'Fada Panqueca');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Dados da mensagem');
    await says(/Reproduzida\s+(Hoje|Ontem) às \d\d:\d\d\s+Lida\s+-/);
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
    await page.click('button', 'Mídia, links e docs');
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

    await page.click('tab', 'Documentos', panel);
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
    await page.click('button', 'Voltar', panel);
    await page.find('region', 'Dados do contato');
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
    await page.click('button', 'Mídia, links e docs');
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
