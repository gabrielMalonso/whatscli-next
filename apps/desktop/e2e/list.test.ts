import assert from 'node:assert/strict';
import {
  findChat,
  chooseAccount,
  inConversation,
  openChat,
  search,
  seesLast,
  seesMessage,
  wordsOf,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario('filters show the chats they name', async (world) => {
  const page = await world.open();
  await page.click('button', /^Não lidas/);
  await page.find('option', /^Astronauta Pipoca .* não lidas?$/);
  assert.deepEqual(await page.all('option', /(?<!não lidas?)$/i), []);

  await page.click('button', 'Arquivadas');
  await page.find('option', /^Senhora Nuvem/);
  assert.deepEqual(await page.all('option', /^Astronauta Pipoca/), []);

  await page.click('button', 'Tudo');
  await page.find('option', /^Astronauta Pipoca/);
  assert.deepEqual(await page.all('option', /^Senhora Nuvem/), []);
});

scenario(
  'chats stand in blocks by day, with the rows the person chose, and an unread one opens without the list',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(960, 640);
    await account.receive('Capitão', 'Cheguei');
    const first = await page.find('group', 'Esperando você');
    await page.find('option', /^Capitão Cenoura .*Cheguei/, first);

    // The rows on screen, each right below the other, and whether the active one is whole there.
    const rows = () =>
      page.run(() => {
        const box = document.querySelector('#chats')!.getBoundingClientRect();
        const places = [...document.querySelectorAll('.block')].map((block) =>
          [...block.querySelectorAll('[role=option]')].map((row) =>
            row.getBoundingClientRect(),
          ),
        );
        const active = document
          .querySelector('.row.active')
          ?.getBoundingClientRect();
        return {
          height: places[0]?.[0]?.height,
          together: places.every((block) =>
            block.every(
              ({ top }, index) =>
                !index || Math.abs(top - block[index - 1]!.bottom) < 1,
            ),
          ),
          whole:
            !!active &&
            active.top >= box.top - 1 &&
            active.bottom <= box.bottom + 1,
        };
      });
    const before = (await rows()).height!;
    await page.run(() => document.documentElement.classList.add('compact'));
    await until('lower rows', async () => (await rows()).height! < before);
    assert.ok((await rows()).together);
    // The last row, far below the first ones, under its own heading.
    await page.click('button', 'Tudo');
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    await page.press('End');
    await until('the last row', async () => (await rows()).whole);
    await page.find('group', /^(Últimos 7 dias|Mais antigas)$/);
    assert.ok((await rows()).together);

    // With no chat open, the unread ones are also there to click.
    await page.click('button', /^Capitão Cenoura .*Cheguei/);
    await inConversation(page, 'Capitão Cenoura');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'who waits for an answer stands first until they get one, and a filter has what agents answered',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(960, 1000);
    const block = (name: string) => page.find('group', name);
    await openChat(page, 'Dona Marmota');
    await page.find(
      'option',
      /^Dona Marmota .*Esperando há \d+ (minuto|hora)s?/,
      await block('Esperando você'),
    );
    await page.type('Já vou ver');
    await page.press('Enter');
    await page.find(
      'option',
      /^Dona Marmota .*Já vou ver/,
      await block('Hoje'),
    );
    await account.receive('Dona', 'Obrigada');
    await page.find(
      'option',
      /^Dona Marmota .*Obrigada/,
      await block('Esperando você'),
    );
    assert.deepEqual(
      await page.all('option', /^Clube/, await block('Esperando você')),
      [],
    );

    await page.click('button', 'Do agente');
    await page.find('option', /^Oráculo da Esquina .*Enviada por um agente/);
    // The owner answered this one, and nobody the other.
    assert.deepEqual(await page.all('option', /^(Lorde|Dona Marmota)/), []);

    await chooseAccount(page, 'Todas as contas');
    await page.click('button', 'Tudo');
    await page.find(
      'option',
      /^Dona Marmota .*Livraria Exemplo/,
      await block('Esperando você'),
    );
  },
  { actions: ['send'] },
);

scenario(
  'what a chat says takes one line or two, and its photo stays in the middle',
  async (world) => {
    const [account] = world.accounts;
    const long =
      'Consegue separar o balão azul e o farol de chocolate até sábado? Passo a pé, se der tempo';
    await account.receive('Fada', 'Oi');
    await account.receive('Capitão', long);
    await account.receive('Homem', 'Gostou?');
    const page = await world.open();
    await page.resize(960, 900);
    const card = async (name: string) => {
      const row = await findChat(page, new RegExp(`^${name}`));
      return page.run((element) => {
        const row = element as unknown as HTMLElement;
        const [outer, avatar, words, marks] = [
          row,
          ...['.avatar', '.preview', '.marks'].map((one) =>
            row.querySelector(one),
          ),
        ].map((element) => element!.getBoundingClientRect());
        const middle = ({ top, bottom }: DOMRect) => (top + bottom) / 2;
        return {
          height: outer!.height,
          lines: Math.round(words!.height / 20),
          centered: Math.abs(middle(outer!) - middle(avatar!)) < 1,
          // The marks stand beside the last line.
          below: Math.abs(words!.bottom - marks!.bottom) < 2,
          inside: words!.bottom <= outer!.bottom && words!.right <= marks!.left,
        };
      }, row);
    };
    const whole = { centered: true, below: true, inside: true };
    const [low, high] = [await card('Fada'), await card('Capitão')];
    assert.deepEqual({ ...low, height: 0 }, { ...whole, height: 0, lines: 1 });
    assert.deepEqual({ ...high, height: 0 }, { ...whole, height: 0, lines: 2 });
    assert.ok(low.height < high.height);

    // What came before the words, since the last answer.
    await findChat(page, /^Homem Biscoito .*Gostou\? .*2 fotos/);

    // Every row that has one line has room for all it says.
    const cut = () =>
      page.run(() =>
        [...document.querySelectorAll('.row:not(.tall) .preview')].flatMap(
          (words) =>
            // A name in a group can be longer than the usual one.
            words.scrollWidth > words.clientWidth &&
            !words.textContent.includes(': ')
              ? [words.textContent]
              : [],
        ),
      );
    await until('one line for what fits', async () => !(await cut()).length);
    await page.resize(1500, 900);
    await until('the same in a wider list', async () => !(await cut()).length);

    await page.run(() => document.documentElement.classList.add('compact'));
    await until(
      'one line in each row',
      async () => (await card('Capitão')).lines === 1,
    );
    assert.equal((await card('Capitão')).height, (await card('Fada')).height);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the buttons of a row take the place of its time, and nothing else moves or is covered',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Dona', 'Oi');
    await account.receive(
      'Capitão',
      'Consegue separar o balão azul e o farol de chocolate até sábado? Passo a pé, se der tempo',
    );
    const page = await world.open();
    await page.resize(960, 900);
    /** Where each part is, and which ones have something over them. */
    const look = async (name: RegExp) =>
      page.run(
        (element) => {
          const row = element as unknown as HTMLElement;
          const parts = ['.title', '.preview', '.wait', '.mark'].map((one) => {
            const { left, right, top, bottom } = row
              .querySelector(one)!
              .getBoundingClientRect();
            const [x, y] = [(left + right) / 2, (top + bottom) / 2];
            const points = [[left + 1, y]];
            // The end of a long name goes below the buttons.
            if (one !== '.title') points.push([right - 1, y]);
            // The mark has a color up to its edges.
            if (one === '.mark') points.push([x, top + 0.5], [x, bottom - 0.5]);
            const covered = points.some(
              ([x, y]) => !document.elementFromPoint(x!, y!)?.closest(one),
            );
            return { one, left, right, top, bottom, covered };
          });
          const buttons = [...row.querySelectorAll('.acts button')].filter(
            (button) => button.checkVisibility({ visibilityProperty: true }),
          );
          const seen = getComputedStyle(row.querySelector('.acts')!).opacity;
          return {
            parts,
            height: row.offsetHeight,
            buttons: buttons.length,
            seen,
          };
        },
        await findChat(page, name),
      );
    const stays = async (name: RegExp) => {
      await page.hover(await page.find('button', 'Mais opções'));
      await until('the time', async () => !(await look(name)).buttons);
      const before = await look(name);
      assert.ok(before.parts.every(({ covered }) => !covered));
      await page.hover(await findChat(page, name));
      await until('its buttons', async () => !!(await look(name)).buttons);
      const { parts, height } = await look(name);
      assert.deepEqual(
        { parts, height },
        { parts: before.parts, height: before.height },
      );
      await until('all of them', async () => {
        const { buttons, seen } = await look(name);
        return buttons === 4 && seen === '1';
      });
    };
    const names = [/^Dona Marmota/, /^Capitão Cenoura/];
    for (const name of names) await stays(name);
    await page.run(() => document.documentElement.classList.add('compact'));
    for (const name of names) await stays(name);
    await chooseAccount(page, 'Todas as contas');
    for (const name of names) await stays(name);
    await page.run(() => document.documentElement.classList.remove('compact'));
    for (const name of names) await stays(name);
    // With its account a chat has three lines, however long its words are.
    const [low, high] = await Promise.all(names.map(look));
    assert.equal(low!.height, high!.height);

    // With the arrows of the keyboard too, and Tab goes on to the last button.
    await page.hover(await page.find('button', 'Mais opções'));
    const [name] = names as [RegExp];
    const before = await look(name);
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    await page.press('PageUp');
    const reached = async () =>
      page.run(
        (row) => (row as unknown as Element).classList.contains('active'),
        await findChat(page, name),
      );
    for (let steps = 0; !(await reached()); steps++) {
      assert.ok(steps < 9, 'the arrows reach the chat');
      await page.press('ArrowDown');
    }
    // They come with the next frame, and before it Tab would pass them by.
    await until('its buttons', async () => (await look(name)).buttons === 4);
    assert.deepEqual((await look(name)).parts, before.parts);
    for (let count = 0; count < 4; count++) await page.press('Tab');
    await page.press('Enter');
    await page.find('menuitem', 'Fixar conversa');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a chat says how many messages are unread, when the runtime knows',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // Tall enough for the chat without scrolling.
    await page.resize(960, 900);
    const menu = async (item: string) => {
      await page.rightClick(await findChat(page, /^Dona Marmota/));
      await page.click('menuitem', item);
    };
    await menu('Marcar como lida');
    await findChat(page, /^Dona Marmota(?!.*não lida)/);
    // By hand there is no message to count.
    await menu('Marcar como não lida');
    await findChat(page, /^Dona Marmota .*Não lida$/);
    await account.receive('Dona', 'Oi');
    await findChat(page, /^Dona Marmota .* \d+ mensage(m|ns) não lidas?$/);
    // In a group some may be missing.
    await page.find(
      'option',
      /^Clube do Balão .* ou mais mensagens não lidas$/,
    );
  },
  { actions: ['mark-read'] },
);

scenario(
  'a search opens the chat, and an old message under either address of a person',
  async (world) => {
    const [account] = world.accounts;
    // Far from each other, and before what the conversation reads at first, so that each needs
    // its own way back.
    const others = async (count: number) => {
      while (count--) await account.receive('12025550101', 'Outro assunto');
    };
    // The first person has a chat under the number and another under the LID.
    await account.receive('12025550101', 'O bilhete azul ficou na gaveta');
    await others(60);
    await account.receive('9000100002', 'O bilhete verde ficou no telhado');
    await others(120);
    const page = await world.open();

    // Without the accent, and with the keyboard only.
    await search(page, 'capitao');
    await findChat(page, /^Capitão Cenoura/);
    // What ends an accent opens nothing. The next one is for the app.
    assert.equal(await page.endAccent('Enter'), false);
    await page.press('Enter');
    await inConversation(page, 'Capitão Cenoura');

    for (const text of [
      'O bilhete azul ficou na gaveta',
      'O bilhete verde ficou no telhado',
    ]) {
      await search(page, text.slice(0, 15));
      await page.click('option', new RegExp(text));
      await inConversation(page, 'Astronauta Pipoca');
      await seesMessage(page, text);
    }
    // To the newest message at once, also when it is too far to be drawn already.
    await page.clickOn(await wordsOf(page, 'O bilhete verde'));
    await page.press('End');
    await seesLast(page, 'Outro assunto');
  },
);

scenario(
  'the starred messages stand in place of the list, and each opens in its chat',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const [account, other] = world.accounts;
    const star = async (chat: string, text: string) => {
      await openChat(page, chat);
      await account.receive(chat.split(' ')[0]!, text);
      await page.rightClick(await wordsOf(page, text));
      await page.click('menuitem', 'Favoritar');
      await page.see('Mensagem favoritada: 1');
    };
    const starred = async () => {
      await page.click('button', 'Mais opções');
      await page.click('menuitem', 'Mensagens favoritas');
      await page.find('button', 'Voltar às conversas');
    };
    await starred();
    await page.see('Nenhuma mensagem favorita.');
    await page.press('Escape');
    // The search is not there among them, and its key brings it back.
    await starred();
    await page.press('/');
    await page.type('marmota');
    await findChat(page, /^Dona Marmota/);
    await page.press('Escape');
    await star('Capitão Cenoura', 'Guarde isto');
    await star('Dona Marmota', 'E isto também');

    await starred();
    await findChat(page, /^Dona Marmota .*E isto também/);
    await page.click('option', /^Capitão Cenoura .*Guarde isto/);
    await inConversation(page, 'Capitão Cenoura');

    // It goes from there when the star goes.
    await page.rightClick(await wordsOf(page, 'Guarde isto'));
    await page.click('menuitem', 'Desfavoritar');
    await page.gone('option', /^Capitão Cenoura/);
    await page.click('button', 'Desfazer');
    await page.click('option', /^Capitão Cenoura .*Guarde isto/);
    await page.click('button', 'Voltar às conversas');
    await page.find('option', /^Astronauta Pipoca/);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['star'] },
);
