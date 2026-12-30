import assert from 'node:assert/strict';
import {
  draft,
  findChat,
  goTo,
  history,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** Which of these the last toast covers, once it is in its place, where it has room for its words. */
const covered = async (page: Page, ...parts: string[]): Promise<string[]> => {
  await until('the toast to be still', () =>
    page.run(() =>
      [...document.querySelectorAll('.toast')].every(
        (toast) => toast.getAnimations().length === 0,
      ),
    ),
  );
  return page.run((parts) => {
    const toast = document.querySelector('.toast')!.getBoundingClientRect();
    if (toast.width < 200 || toast.left < 0 || toast.right > innerWidth)
      return [`no room: ${toast.left} to ${toast.right}`];
    return parts.filter((part) => {
      const box = [...document.querySelectorAll(part)]
        .at(-1)!
        .getBoundingClientRect();
      return (
        toast.bottom > box.top &&
        toast.top < box.bottom &&
        toast.right > box.left &&
        toast.left < box.right
      );
    });
  }, parts);
};
const written = '.composer .box';
const read = '.conversation .bubble';

scenario(
  'what the app says is over an open window without closing it, and never over what is written or read',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Clube', 'Vamos?');
    const page = await world.open();
    await page.resize(960, 700);
    const choose = (...items: (string | RegExp)[]) =>
      chooseOf(/^Dona Marmota/, ...items);
    const chooseOf = async (name: RegExp, ...items: (string | RegExp)[]) => {
      await page.rightClick(await findChat(page, name));
      for (const item of items) await page.click('menuitem', item);
    };

    // Any other click there closes the photo.
    const row = await goTo(page, 'Mostruário de Mensagens', 'Uma foto com');
    await choose('Arquivar');
    await page.see('Conversa arquivada');
    await page.click('button', 'Abrir a foto', row);
    const photo = await page.find('dialog', 'Foto');
    await page.click('button', 'Desfazer', photo);
    await until('the undo', () => account.actions.length === 2);
    await page.find('dialog', 'Foto');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');

    await openChat(page, 'Clube do Balão');
    await page.type('Levo o');
    await choose('Arquivar');
    await page.see('Conversa arquivada');
    assert.deepEqual(await covered(page, written, read), []);
    await page.press('Control', 'k');
    const window = await page.find('dialog', /^Buscar conversas/);
    await page.click('button', 'Desfazer');
    await until('the undo', () => account.actions.length === 4);
    // The window stays, and what is typed goes on into it.
    await page.type('dona');
    await page.find('option', /^Dona Marmota/, window);
    await page.press('Escape');
    await page.gone('dialog', /^Buscar conversas/);
    await until('the draft', async () => (await draft(page)) === 'Levo o');

    // The toast slides off the chats that are away, open or not, while they are a small part of
    // the list.
    const clear = async () => !(await covered(page, '.away')).length;
    await choose('Adiar', /^Amanhã/);
    await page.find('button', 'Desfazer');
    await until('the toast to make room', clear);
    await page.click('button', /^Adiadas 1$/);
    await page.find('group', 'Adiadas');
    // A new one: the other may have had its time by now.
    await chooseOf(/^Homem Biscoito/, 'Arquivar');
    await page.see('Conversa arquivada');
    await until('the toast to make room', clear);
    // Of a lower list they are a large one, and above them it would be at the top.
    await page.resize(960, 480);
    await chooseOf(/^Astronauta Pipoca/, 'Arquivar');
    await page.see('Conversa arquivada');
    await until('the toast at the foot of the list', () =>
      page.run(() => {
        const { bottom } = document
          .querySelector('.toast')!
          .getBoundingClientRect();
        const end = document
          .querySelector('#chats')!
          .getBoundingClientRect().bottom;
        return bottom < end && end - bottom < 80;
      }),
    );

    // With one pane, the conversation has nothing beside it.
    await page.resize(480, 640);
    await page.wheel(await history(page), 5000);
    await seesLast(page, 'Vamos?');
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.click('menuitem', 'Copiar');
    await page.see('Copiado');
    assert.deepEqual(await covered(page, written, read, 'header'), []);
  },
  { actions: ['archive'] },
);
