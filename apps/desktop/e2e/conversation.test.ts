import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  fits,
  goTo,
  history,
  inConversation,
  messageWith,
  openChat,
  position,
  scrollUp,
  search,
  seesLast,
  seesMessage,
  staysAt,
  wordsOf,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'the place in a long conversation survives loading, a new message and another account',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const olderPages = () =>
      first.commands.filter(
        ({ command, offset }) => command === 'messages' && Number(offset) > 0,
      ).length;
    // Each step checks that what is on screen moved only by the wheel, also as pages load.
    while (olderPages() < 2) await scrollUp(page);

    const place = (await position(page))!;
    await first.receive('Capitão', 'O navio de papel chegou');
    await page.find('button', 'Novas mensagens');
    await staysAt(page, place);

    await chooseAccount(page, second.name);
    await openChat(page, 'Clube do Balão');
    await chooseAccount(page, first.name);
    await inConversation(page, 'Capitão Cenoura');
    await staysAt(page, place);

    await page.click('button', 'Novas mensagens');
    await seesLast(page, 'O navio de papel chegou');

    // At the end, something draws the messages again before the page hears of a turn of the wheel.
    const left = await page.run(() => {
      const area = document.querySelector('.conversation .area')!;
      area.scrollTop -= 200;
      const { scrollTop } = area;
      const bubble = [...area.querySelectorAll('.bubble')].at(-1)!;
      const click = { bubbles: true, cancelable: true };
      bubble.dispatchEvent(new MouseEvent('contextmenu', click));
      return scrollTop;
    });
    await page.find('menuitem', 'Responder');
    await page.drawn();
    assert.equal(
      await page.run(
        () => document.querySelector('.conversation .area')!.scrollTop,
      ),
      left,
    );
  },
);

scenario(
  'a call shows while it rings and changes where it is, without moving what is read',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const calls = () =>
      page.run(() =>
        [...document.querySelectorAll('.conversation .call span')].map(
          ({ textContent }) => textContent,
        ),
      );
    const shows = (...expected: string[]) =>
      until('the calls', async () => `${await calls()}` === `${expected}`);
    // Of another chat, so it is not in this one.
    await account.order('call Clube incoming voice offered');
    await openChat(page, 'Capitão Cenoura');
    await account.order('call Capitão incoming voice offered');
    await shows('Ligação de voz · Chamando…');
    await account.order('call Capitão incoming voice not-answered missed');
    await shows('Ligação de voz · Não atendida');

    await scrollUp(page);
    const place = (await position(page))!;
    await account.order('call Capitão outgoing video completed');
    await page.find('button', 'Novas mensagens');
    await staysAt(page, place);
    await page.click('button', 'Novas mensagens');
    await shows(
      'Ligação de voz · Não atendida',
      'Ligação de vídeo · Terminada',
    );
  },
);

scenario(
  'a quote goes to its message, also far back, and says when there is none',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const older = () =>
      account.commands.filter(
        ({ command, offset }) => command === 'messages' && Number(offset) > 0,
      ).length;
    await until('an old message', async () => {
      await page.run(() => {
        document.querySelector('.conversation .area')!.scrollTop = 0;
      });
      return older() >= 2;
    });
    // One that can be quoted, whole on screen.
    const key = await until('its row', () =>
      page.run(() => {
        const area = document.querySelector('.conversation .area')!;
        const { top, bottom } = area.getBoundingClientRect();
        const row = [...area.querySelectorAll<HTMLElement>('.entry')].find(
          (row) => {
            const place = row.getBoundingClientRect();
            return (
              row.querySelector('.text') &&
              place.top > top &&
              place.bottom < bottom
            );
          },
        );
        return row?.dataset.key ?? null;
      }),
    );
    const bubble = await page.run(
      (key) => document.querySelector(`[data-key="${key}"] .bubble`)!,
      key,
    );
    await page.rightClick(bubble);
    await page.click('menuitem', 'Responder');
    await page.type('achei');
    await page.press('Enter');
    await seesLast(page, 'achei');
    // Another chat lets go of what was read.
    await openChat(page, 'Clube do Balão');
    await openChat(page, 'Capitão Cenoura');
    await seesLast(page, 'achei');
    const read = older();
    const quote = async () =>
      page.find('button', /./, await messageWith(page, 'achei'));
    const arrives = () =>
      until('the quoted message, in the middle', () =>
        page.run((key) => {
          const row = document.querySelector(`[data-key="${key}"].target`);
          const area = document.querySelector('.conversation .area')!;
          if (!row || area.getAnimations().length) return false;
          const [inner, outer] = [row, area].map((element) =>
            element.getBoundingClientRect(),
          );
          const from = (place?: DOMRect) => place!.top + place!.height / 2;
          return Math.abs(from(inner) - from(outer)) < 2;
        }, key),
      );
    await page.clickOn(await quote());
    await arrives();
    assert.ok(older() > read, 'nothing older was read');
    await page.click('button', 'Mais recentes');
    await seesLast(page, 'achei');

    // The same with the keyboard, which then is with the text box.
    await page.run((quote) => quote.focus(), await quote());
    await page.press('Enter');
    await arrives();
    await page.type('oi');
    assert.equal(await draft(page), 'oi');

    await openChat(page, 'Mostruário de Mensagens');
    const lost = await messageWith(page, 'algo que não está aqui');
    await page.clickOn(await page.find('button', /./, lost));
    await page.see('A mensagem não aparece mais nesta conversa.');
  },
  { actions: ['send'] },
);

scenario(
  'another width keeps the end in sight, the place, and long names inside the window',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await first.receive('Capitão', 'A última é esta');
    await seesLast(page, 'A última é esta');
    // Narrow, the list leaves the screen.
    for (const [width, height] of [
      [500, 640],
      [1300, 900],
      [960, 400],
    ] as const) {
      await page.resize(width, height);
      await seesLast(page, 'A última é esta');
    }

    for (let step = 0; step < 5; step++) await scrollUp(page);
    const place = (await position(page))!;
    for (const width of [500, 1300]) {
      await page.resize(width, 640);
      await staysAt(page, place);
    }

    await chooseAccount(page, second.name);
    const long = 'Supercalifragilisticoexpialidocioso';
    await page.click('option', new RegExp(`^${long}`));
    await page.find('region', new RegExp(`^${long}`));
    await until('its messages', async () => position(page));
    for (const width of [1300, 960, 500]) {
      await page.resize(width, 640);
      await history(page);
      await fits(page);
    }
  },
);

scenario(
  'an open conversation says that the runtime went away, and goes on when it is back',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    for (let step = 0; step < 4; step++) await scrollUp(page);
    const place = (await position(page))!;

    await account.down();
    await page.see('As mensagens podem estar atrasadas.');
    await page.see('A conta está desligada.');
    await staysAt(page, place);

    await account.receive('Capitão', 'Escrita durante a queda');
    await account.up();
    await page.find('button', 'Novas mensagens');
    await staysAt(page, place);
    await page.click('button', 'Novas mensagens');
    await seesLast(page, 'Escrita durante a queda');
  },
);

scenario(
  'a link opens in the browser on a click, and only then',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive(
      'Capitão',
      'Veja https://exemplo.invalid/a_b?c=1&d=$(x) e ftp://exemplo.invalid/',
    );
    await seesLast(page, 'Veja https://');
    const address = 'https://exemplo.invalid/a_b?c=1&d=$(x)';
    const link = await page.find('link', address);
    assert.equal(await page.run((link) => link.title, link), address);
    assert.equal((await page.all('link', /ftp/)).length, 0);
    assert.deepEqual(world.opened, []);
    await page.clickOn(link);
    await until('the browser', () => world.opened.length > 0);
    assert.deepEqual(world.opened, [address]);
    await seesLast(page, 'Veja https://');

    // Without http, as in WhatsApp Web: the whole address shows before the click.
    await account.receive(
      'Capitão',
      'Ou example.com/a, fulano@example.com e arquivo.pdf',
    );
    await seesLast(page, 'Ou example.com');
    for (const [shown, opens] of [
      ['example.com/a', 'https://example.com/a'],
      ['fulano@example.com', 'mailto:fulano@example.com'],
    ] as const) {
      const bare = await page.find('link', shown);
      assert.equal(await page.run((link) => link.title, bare), opens);
      await page.clickOn(bare);
      await until(opens, () => world.opened.at(-1) === opens);
    }
    assert.equal(world.opened.length, 3);
    assert.equal((await page.all('link', /arquivo/)).length, 0);

    // Neither do a preview and a place, and both say where they lead.
    const showcase = 'Mostruário de Mensagens';
    await openChat(page, showcase);
    const row = await goTo(page, showcase, 'caminho_com');
    const preview = await page.find('link', /^Feira de balões inventada/, row);
    const drawn = await page.run((card) => card.innerText, preview);
    assert.match(drawn, /exemplo\.invalid\s*$/);
    // A long one is not cut: its end says whose site it is.
    const hidden = await page.run((card) => {
      const site = card.querySelector('.size')!;
      const { textContent } = site;
      site.textContent = `${'banco.example.'.repeat(17)}outro.example`;
      const hidden = site.scrollHeight - site.clientHeight;
      site.textContent = textContent;
      return hidden;
    }, preview);
    assert.equal(hidden, 0);
    await goTo(page, showcase, 'Resposta ao convite');
    const map = await page.find('link', /^Praça dos Balões/);
    assert.equal(world.opened.length, 3);
    await page.clickOn(map);
    await until('the map', () => world.opened.length > 3);
    await page.click(
      'link',
      /^Feira de balões inventada/,
      await goTo(page, showcase, 'caminho_com'),
    );
    await until('the site', () => world.opened.length > 4);
    assert.deepEqual(world.opened.slice(3), [
      'https://www.google.com/maps?q=-10.5,20.25',
      'https://exemplo.invalid/caminho_com_sublinhado?x=1',
    ]);
  },
);

scenario(
  'messages are copied in order, and who one mentions has a name in it, in its quote and in the search',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await seesLast(page, '🎈');
    const copied = await page.run(() => {
      const row = (text: string) =>
        [...document.querySelectorAll<HTMLElement>('.entry')].find((row) =>
          row.innerText.includes(text),
        )!;
      // From the empty space beside a message to the end of a later one.
      getSelection()!.setBaseAndExtent(
        row('Uma notícia'),
        0,
        row('Várias reações').querySelector('.text')!,
        1,
      );
      return getSelection()!.toString();
    });
    assert.deepEqual(
      copied.split('\n').map((line) => line.trim()),
      [
        'Uma notícia fictícia',
        'Texto corrigido depois',
        'Mostruário de Mensagens',
        'Mensagem apagada',
        'Resposta a algo apagado',
        'Texto corrigido',
        'Mensagem apagada',
        'Conteúdo indisponível',
        'Aguardando esta mensagem',
        'Visualização única · abra no celular',
        'Várias reações',
      ],
    );

    // What cannot be forwarded holds the others too, and is not left out in silence.
    await page.rightClick(await wordsOf(page, 'Várias reações'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', 'Selecionar: Contato');
    await page.see('Nem todas podem ser encaminhadas.');
    await page.press('Escape');

    const text =
      'Venham @Astronauta Pipoca, @Baronesa Abacate e @Contato sem nome!';
    await search(page, 'Venham');
    const found = await page.find('option', /Venham/);
    await page.see(text, found);
    await page.clickOn(found);
    await seesMessage(page, 'Venham');
    await page.see(text, await messageWith(page, 'Venham'));
    await page.see(text, await messageWith(page, 'Resposta ao convite'));
    assert.equal(await page.sees('@9000'), false, 'a LID is on screen');
  },
);
