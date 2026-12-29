import assert from 'node:assert/strict';
import {
  chooseAccount,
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
  },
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
  'who a message mentions has a name in it, in its quote and in the search',
  async (world) => {
    const page = await world.open();
    const text =
      'Venham @Astronauta Pipoca, @Baronesa Abacate e @Contato sem nome!';
    await search(page, 'Venham');
    const found = await page.find('option', /Venham/);
    await page.see(text, found);
    await page.clickOn(found);
    await inConversation(page, 'Mostruário de Mensagens');
    await seesMessage(page, 'Venham');
    await page.see(text, await messageWith(page, 'Venham'));
    await page.see(text, await messageWith(page, 'Resposta ao convite'));
    assert.equal(await page.sees('@9000'), false, 'a LID is on screen');
  },
);

scenario(
  'a link preview, a location and a poll show what they bring, and open only on a click',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    const row = await goTo(page, 'Mostruário de Mensagens', 'caminho_com');
    const preview = await page.find('link', /^Feira de balões inventada/, row);
    const drawn = await page.run(
      (card) => (card as HTMLElement).innerText,
      preview as unknown,
    );
    assert.match(drawn, /exemplo\.invalid\s*$/);
    assert.deepEqual(world.opened, []);
    await page.clickOn(preview);
    const address = 'https://exemplo.invalid/caminho_com_sublinhado?x=1';
    await until('the browser', () => world.opened.length > 0);
    assert.deepEqual(world.opened, [address]);

    // What a sender chose neither hides the end of the site nor makes the card huge.
    await page.run((card) => {
      const button = card as HTMLElement;
      button.querySelector('.size')!.textContent =
        `${'banco.example.'.repeat(17)}outro.example`;
      const sliver = document.createElement('canvas');
      [sliver.width, sliver.height] = [1, 4000];
      sliver.toBlob((blob) => {
        button.querySelector('img')!.src = URL.createObjectURL(blob!);
      });
    }, preview as unknown);
    const [height, hidden] = await until('the other image', () =>
      page.run((card) => {
        const button = card as HTMLElement;
        const site = button.querySelector('.size')!;
        return (
          button.querySelector('img')!.naturalHeight === 4000 && [
            button.offsetHeight,
            site.scrollHeight - site.clientHeight,
          ]
        );
      }, preview as unknown),
    );
    assert.ok(height! < 300, `${height} pixels high`);
    assert.equal(hidden, 0);

    await goTo(page, 'Mostruário de Mensagens', 'Resposta ao convite');
    await page.click('link', /^Praça dos Balões/);
    await until('the map', () => world.opened.length > 1);
    assert.equal(world.opened[1], 'https://www.google.com/maps?q=-10.5,20.25');
    await page.see('De que cor vai ser o balão?');
    await page.see('Amarelo com bolinhas');
    await page.see('Votos no celular');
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
    assert.equal(
      await page.run((link) => (link as HTMLElement).title, link as unknown),
      address,
    );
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
      assert.equal(
        await page.run((link) => (link as HTMLElement).title, bare as unknown),
        opens,
      );
      await page.clickOn(bare);
      await until(opens, () => world.opened.at(-1) === opens);
    }
    assert.equal(world.opened.length, 3);
    assert.equal((await page.all('link', /arquivo/)).length, 0);
  },
);

scenario(
  'a selection over several messages shows only behind what they say, and copies it in order',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await seesLast(page, '🎈');
    const before = await page.screenshot();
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
        'Várias reações',
      ],
    );
    // Only the pixels tell: WebKit paints the empty space of a block without saying so.
    const paintedIn = (after: Buffer) =>
      page.run(
        async (...images) => {
          const [one, other] = await Promise.all(
            images.map(async (image) => {
              const bytes = Uint8Array.from(atob(image as string), (letter) =>
                letter.charCodeAt(0),
              );
              const bitmap = await createImageBitmap(new Blob([bytes]));
              const canvas = new OffscreenCanvas(innerWidth, innerHeight);
              const context = canvas.getContext('2d')!;
              context.drawImage(bitmap, 0, 0, innerWidth, innerHeight);
              return context.getImageData(0, 0, innerWidth, innerHeight).data;
            }),
          );
          if (one!.every((value) => value === 0))
            throw new Error('The photo could not be read');
          const area = document
            .querySelector('.conversation .area')!
            .getBoundingClientRect();
          // As wide as the messages: beside them the scrollbar fades by itself.
          const { left, right } = document
            .querySelector('.conversation .entry')!
            .getBoundingClientRect();
          const texts = [...document.querySelectorAll('.selectable')].flatMap(
            (element) => [...element.getClientRects()],
          );
          const inside = (x: number, y: number) =>
            texts.some(
              ({ left, right, top, bottom }) =>
                x >= left - 1 &&
                x <= right + 1 &&
                y >= top - 1 &&
                y <= bottom + 1,
            );
          const painted = { inside: 0, outside: [] as string[] };
          for (let y = Math.ceil(area.top); y < area.bottom - 1; y++)
            for (let x = Math.ceil(left); x < right - 1; x++) {
              const at = (y * innerWidth + x) * 4;
              // The round corners of a bubble can be drawn again a shade away, which nobody sees.
              if (
                [0, 1, 2].every(
                  (part) =>
                    Math.abs(one![at + part]! - other![at + part]!) <= 8,
                )
              )
                continue;
              if (inside(x, y)) painted.inside++;
              else
                painted.outside.push(
                  `${x},${y} ${document.elementFromPoint(x, y)?.outerHTML.slice(0, 60)}: ${[one, other].map((photo) => photo!.slice(at, at + 3).join()).join(' > ')}`,
                );
            }
          painted.outside.splice(20);
          return painted;
        },
        before.toString('base64'),
        after.toString('base64'),
      );
    // The photo can be older than the selection. What is painted is judged once the words are.
    let painted = { inside: 0, outside: [] as string[] };
    await until('the selection to be painted', async () => {
      painted = await paintedIn(await page.screenshot());
      return painted.inside > 1000;
    });
    assert.deepEqual(painted.outside, []);
  },
);

scenario(
  'the list has one edge, and the hour of a message stands on the last line of its words',
  async (world) => {
    const page = await world.open();
    const edges = await page.run(() =>
      ['h1', '.search', '.filters button', '.heading', '.block'].map(
        (name) =>
          document.querySelector(`.list ${name}`)!.getBoundingClientRect().left,
      ),
    );
    assert.equal(new Set(edges).size, 1, `edges at ${edges.join(', ')}`);

    await openChat(page, 'Mostruário de Mensagens');
    // How much lower than the words each hour is: 0, or whole lines when it does not fit beside.
    const lower = () =>
      page.run(() => {
        const baseline = (element: Element) => {
          const probe = document.createElement('span');
          probe.style.display = 'inline-block';
          element.append(probe);
          const { bottom } = probe.getBoundingClientRect();
          probe.remove();
          return bottom;
        };
        return [...document.querySelectorAll('.text + .meta')].map((meta) => ({
          text: (meta.parentElement as HTMLElement).innerText,
          by:
            baseline(meta.querySelector('time')!) -
            baseline(meta.previousElementSibling!),
        }));
      });
    for (const words of ['Texto corrigido depois', '🎈']) {
      const places = await until(`the message ${words}`, async () => {
        const found = await lower();
        return found.some(({ text }) => text.includes(words)) && found;
      });
      const { by } = places.find(({ text }) => text.includes(words))!;
      assert.ok(Math.abs(by) < 0.5, `${words}: ${by} pixels lower`);
    }
  },
);
