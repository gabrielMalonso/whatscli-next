import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  inConversation,
  messageWith,
  openChat,
  search,
  seesMessage,
  wordsOf,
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

scenario(
  'what is typed after a click on the messages enters the box, but not with a menu or photo open',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await page.type('Guarde');
    const holds = (whole: string) =>
      until(`"${whole}"`, async () => (await draft(page)) === whole);
    // The keys are the menu's while it is open.
    await page.rightClick(await messageWith(page, 'Invertida'));
    await page.find('menuitem', 'Responder');
    await page.type('x');
    await page.press('Escape');
    await page.gone('menuitem', 'Responder');
    assert.equal(await draft(page), 'Guarde');

    await page.clickOn(await wordsOf(page, 'Invertida'));
    // Already, not with the first key: that is too late for an accent.
    assert.equal(
      await page.run(() => document.activeElement?.tagName),
      'TEXTAREA',
    );
    // The keys that scroll are still for the messages.
    const top = () =>
      page.run(
        () => document.querySelector('[aria-label="Mensagens"]')!.scrollTop,
      );
    const before = await top();
    await page.press('PageUp');
    await until('older messages', async () => (await top()) < before - 100);
    // Without accents: the driver loses them once the box had lost the keyboard.
    await page.type(' isto');
    await holds('Guarde isto');

    // And the photo's.
    const photo = 'Uma foto com';
    await search(page, photo);
    await page.click('option', new RegExp(photo));
    const row = await messageWith(page, photo);
    await seesMessage(page, photo);
    await page.click('button', 'Abrir a foto', row);
    await page.find('dialog', 'Foto');
    await page.type('x');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    assert.equal(await draft(page), 'Guarde isto');
    // Its button has the keyboard again.
    await page.type('k');
    await holds('Guarde istok');
  },
);

scenario(
  'the text box has the keyboard again after the question about the key of Groq',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await page.rightClick(await page.find('button', 'Tocar'));
    await page.click('menuitem', 'Chave do Groq');
    await page.find('dialog', 'Transcrever com o Groq');
    await page.press('Escape');
    await page.gone('dialog', 'Transcrever com o Groq');
    // Not what is typed: a letter would go to the box from the messages too.
    await until('the box', () =>
      page.run(() => document.activeElement?.tagName === 'TEXTAREA'),
    );
  },
);
