import assert from 'node:assert/strict';
import {
  draft,
  filter,
  inConversation,
  openChat,
  search,
  seesLast,
  seesMessage,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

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
  'what was left in the box of an archived chat waits for the person above, and asks nothing of WhatsApp',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const nuvem = /^Senhora Nuvem/;
    const waits = async (from: Page, name: RegExp) =>
      from.find('option', name, await from.find('group', /^Esperando você/));

    await filter(page, 'Arquivadas');
    await openChat(page, 'Senhora Nuvem');
    await page.type('Falta o farol');
    await filter(page, 'Tudo');
    await openChat(page, 'Clube do Balão');
    await waits(page, /^Senhora Nuvem.*Rascunho:.*Falta o farol.*Arquivada/);
    await page.type('Levo o remo');
    await openChat(page, 'Senhora Nuvem');
    await waits(page, /^Clube do Balão.*Rascunho:.*Levo o remo/);
    assert.equal(await draft(page), 'Falta o farol');

    // As the app opens again, it reads down to it.
    await until('the text on the disk', () =>
      world.drafts.text.includes('Levo o remo'),
    );
    const again = await world.reopen();
    await waits(again, /^Senhora Nuvem.*Rascunho:/);
    await waits(again, /^Clube do Balão.*Rascunho:/);
    await filter(again, 'Arquivadas');
    await again.find('option', nuvem);
    await filter(again, 'Tudo');

    await openChat(again, 'Senhora Nuvem');
    await again.press('Control', 'a');
    await again.press('Delete');
    await until('an empty box', async () => (await draft(again)) === '');
    await waits(again, nuvem);
    await openChat(again, 'Clube do Balão');
    await again.gone('option', nuvem);
    await filter(again, 'Arquivadas');
    await again.find('option', nuvem);
    assert.deepEqual(account.actions, []);
  },
);
