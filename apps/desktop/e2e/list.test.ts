import assert from 'node:assert/strict';
import {
  findChat,
  inConversation,
  search,
  seesLast,
  seesMessage,
  wordsOf,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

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
