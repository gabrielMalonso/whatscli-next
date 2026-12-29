import assert from 'node:assert/strict';
import {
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
  'a chat says how many messages are unread, when the runtime knows',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // Tall enough for the chat without scrolling.
    await page.resize(960, 900);
    const menu = async (item: string) => {
      await page.rightClick(await page.find('option', /^Dona Marmota/));
      await page.click('menuitem', item);
    };
    await menu('Marcar como lida');
    await page.find('option', /^Dona Marmota(?!.*não lida)/);
    // By hand there is no message to count.
    await menu('Marcar como não lida');
    await page.find('option', /^Dona Marmota .*Não lida$/);
    await account.receive('Dona', 'Oi');
    await page.find('option', /^Dona Marmota .* \d+ mensage(m|ns) não lidas?$/);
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
    await page.find('option', /^Capitão Cenoura/);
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
    await page.find('option', /^Dona Marmota/);
    await page.press('Escape');
    await star('Capitão Cenoura', 'Guarde isto');
    await star('Dona Marmota', 'E isto também');

    await starred();
    await page.find('option', /^Dona Marmota .*E isto também/);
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
