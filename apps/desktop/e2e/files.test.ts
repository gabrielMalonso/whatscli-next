import assert from 'node:assert/strict';
import {
  goTo,
  keyOf,
  messageWith,
  openChat,
  placeOf,
  staysAt,
} from './support/conversation.ts';
import type { Command } from './support/account.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const chat = 'Mostruário de Mensagens';

/** Whether a command asks for the file of the message in this row. */
async function isFor(
  page: Page,
  row: Element,
): Promise<(command: Command) => boolean> {
  const key = await keyOf(page, row);
  return ({ command, messageId }) =>
    command === 'download' && key.endsWith(` ${String(messageId)}`);
}

/** How many of these commands ask for that file. */
const downloads = async (
  page: Page,
  row: Element,
  commands: readonly Command[],
): Promise<number> => commands.filter(await isFor(page, row)).length;

/** How far the video in this message is, in seconds, while it plays. */
const played = (page: Page, row: Element) =>
  page.run((row) => {
    const video = (row as HTMLElement).querySelector('video');
    return video && !video.paused ? video.currentTime : 0;
  }, row as unknown);

scenario(
  'a video waits for a click, can be cancelled, and plays in its place',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, chat);
    // The WebM one, which plays without a decoder of H.264.
    const row = await messageWith(page, '0:12 · 200 kB');
    await page.find('button', /^Tocar o vídeo/, row);
    assert.equal(await downloads(page, row, account.commands), 0);

    // Only its own: the app brings few at once, and the messages around it have files too.
    const answer = account.holdAnswersTo(await isFor(page, row));
    await page.click('button', /^Tocar o vídeo/, row);
    await page.see('Carregando…', row);
    const coming = () => downloads(page, row, account.pending);
    await until('the request', async () => (await coming()) === 1);
    await page.click('button', 'Cancelar', row);
    await page.find('button', /^Tocar o vídeo/, row);
    // Its answer is held, so only the app can end it.
    await until('the app to let go of it', async () => (await coming()) === 0);
    // The click brought it whole on screen: from here on nothing moves.
    const place = await placeOf(page, row);
    answer();
    await page.click('button', /^Tocar o vídeo/, row);
    await until('the video to play', async () => (await played(page, row)) > 1);
    assert.equal(await downloads(page, row, account.commands), 2);
    await staysAt(page, place);
  },
);

scenario(
  'a PDF opens over the window, and says why when it cannot',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const old = await goTo(page, chat, 'Só o celular ainda tem este');
    const paper = await messageWith(page, 'relatorio-ficticio');
    assert.equal(await downloads(page, paper, account.commands), 0);
    await page.click('button', 'Abrir', paper);
    await page.find('dialog', /^relatorio-ficticio/);
    // The viewer of the system is a page in a page.
    await until('the words of the PDF', () =>
      page.inFrame(2, () => page.sees('Nada aqui é de uma pessoa.')),
    );
    await page.click('button', 'Fechar');
    await page.gone('dialog', /./);

    await page.click('button', 'Abrir', old);
    const viewer = await page.find('dialog', 'antigo.pdf');
    await page.see('Não está mais no servidor.', viewer);
    await page.find('button', 'Pedir ao celular', viewer);
    await page.click('button', 'Fechar');
    await page.gone('dialog', /./);

    // Its name says PDF, and its bytes say HTML.
    const pretender = await messageWith(page, 'parece-um.pdf');
    await page.click('button', 'Abrir', pretender);
    const refused = await page.find('dialog', 'parece-um.pdf');
    await page.see('Este formato não abre aqui.', refused);
    assert.deepEqual(await page.all('button', 'Tentar de novo', refused), []);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a document is saved whole where the person chooses, or not at all',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // It has no words to search for, so the way to it is a message nearby.
    await goTo(page, chat, 'Só o celular ainda tem este');
    const sheet = await messageWith(page, 'vsc.csv');
    await page.click('button', 'Salvar', sheet);
    await world.answerSave('Escape');
    await page.click('button', 'Salvar', sheet);
    await world.answerSave('Enter');
    await page.see('Salvo', sheet);
    // Its declared name tries to leave the folder and to hide how it ends.
    const saved = [
      {
        name: '_caixasvsc.csv',
        mode: 0o600,
        text: 'fruta;caixas\nlimao;12\nabacaxi;7\n',
      },
    ];
    assert.deepEqual(world.saved, saved);
    // Giving up the first time asked the runtime for nothing.
    assert.equal(await downloads(page, sheet, account.commands), 1);

    // This one stops half way until the test lets it go on, so only the app can end it.
    const long = () => messageWith(page, 'caixas-de-muitos-anos.csv');
    const rest = account.holdAnswersTo(
      await isFor(page, await long()),
      2_000_000,
    );
    await page.click('button', 'Salvar', await long());
    await world.answerSave('Enter');
    await page.see(' de 40,0 MB', await long());
    // It goes on in another chat, and stops when asked to.
    await page.click('button', 'Limpar pesquisa');
    await openChat(page, 'Clube do Balão');
    await openChat(page, chat);
    await page.see(' de 40,0 MB', await long());
    const coming = async () => downloads(page, await long(), account.pending);
    assert.equal(await coming(), 1);
    await page.click('button', 'Cancelar', await long());
    await page.find('button', 'Salvar', await long());
    await until('the app to let go of it', async () => (await coming()) === 0);
    rest();
    assert.deepEqual(world.saved, saved);
    assert.deepEqual(account.actions, []);
  },
);
