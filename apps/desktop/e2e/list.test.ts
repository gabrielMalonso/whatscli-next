import assert from 'node:assert/strict';
import { inConversation, search, seesMessage } from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario('filters show the chats they name', async (world) => {
  const page = await world.open();
  await page.click('button', /^Não lidas/);
  await page.find('option', /^Astronauta Pipoca .*Não lida$/);
  assert.deepEqual(await page.all('option', /(?<!Não lida)$/), []);

  await page.click('button', 'Arquivadas');
  await page.find('option', /^Senhora Nuvem/);
  assert.deepEqual(await page.all('option', /^Astronauta Pipoca/), []);

  await page.click('button', 'Tudo');
  await page.find('option', /^Astronauta Pipoca/);
  assert.deepEqual(await page.all('option', /^Senhora Nuvem/), []);
});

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
  },
);
