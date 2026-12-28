import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  inConversation,
  openChat,
  search,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario('a draft goes on from its end, without a click', async (world) => {
  const page = await world.open();
  const [first, second] = world.accounts;
  await openChat(page, 'Capitão Cenoura');
  await page.type('Guarde');
  await openChat(page, 'Clube do Balão');
  await page.type('Outra coisa');
  await openChat(page, 'Capitão Cenoura');
  await page.type(' o mapa');
  await until(
    'both parts',
    async () => (await draft(page)) === 'Guarde o mapa',
  );

  await chooseAccount(page, second.name);
  await openChat(page, 'Clube do Balão');
  assert.equal(await draft(page), '');
  await chooseAccount(page, first.name);
  await inConversation(page, 'Capitão Cenoura');
  await page.type(' azul');
  await until(
    'the third part',
    async () => (await draft(page)) === 'Guarde o mapa azul',
  );
});

scenario(
  'while a message is on its way the window asks before closing, and a late refusal leaves the search alone',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.order('refuse');
    const answer = account.holdAnswersTo('send');
    await page.type('Guarde o mapa');
    await page.press('Enter');
    await until('the send', () => account.actions.length === 1);

    await world.pressClose();
    // An alert has no name of its own, only its words.
    const notice = await page.find('alert', '');
    await page.see('Feche de novo para sair assim mesmo.', notice);
    const covered = await page.run(
      (notice, box) => {
        const [a, b] = [notice, box].map((element) =>
          (element as unknown as HTMLElement).getBoundingClientRect(),
        );
        return a!.bottom > b!.top && a!.right > b!.left && a!.left < b!.right;
      },
      notice as unknown,
      (await page.find('textbox', 'Mensagem')) as unknown,
    );
    assert.equal(covered, false, 'the notice is over the text box');

    // The person is already searching when the runtime says no.
    await search(page, 'capi');
    answer();
    await page.see('Não enviada:');
    await page.type('tao');
    await page.find('option', /^Capitão Cenoura/);
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'capitao',
    );
    assert.equal(await draft(page), 'Guarde o mapa');
    assert.equal(account.actions.length, 1);
  },
  { actions: ['send'] },
);
