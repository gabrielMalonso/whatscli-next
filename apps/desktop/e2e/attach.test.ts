import assert from 'node:assert/strict';
import { lastRow, openChat } from './support/conversation.ts';
import { choose } from './support/files.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const caption = (page: Page) =>
  page.run(
    () => document.querySelector<HTMLTextAreaElement>('.tray textarea')!.value,
  );

/** The system changes the caption in the middle of a click on another file. */
const correctAndChoose = (
  page: Page,
  more: string,
  file: string,
  events: readonly string[],
) =>
  page.run(
    (more, file, events) => {
      const field =
        document.querySelector<HTMLTextAreaElement>('.tray textarea')!;
      const button = document.querySelector(`.tray [aria-label="${file}"]`)!;
      const send = (type: string) =>
        button.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      if (events[0] === 'mousedown') send('mousedown');
      field.setRangeText(more, field.value.length, field.value.length, 'end');
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      for (const type of events) if (type !== 'mousedown') send(type);
    },
    more,
    file,
    events,
  );

scenario(
  'a photo and a document leave on a click, with their captions, and a failure waits',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const sent = () => account.actions;
    await openChat(page, 'Capitão Cenoura');

    await page.click('button', 'Anexar');
    await page.find('menuitem', 'Fotos e vídeos');
    await page.press('Escape');
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await page.see('Enviar para Capitão Cenoura');
    await choose(page, 'Escolher: Documento', ['mapa.txt']);
    await page.see('1 foto e 1 documento');
    // Choosing sent nothing, and it was seen on screen before the click.
    assert.deepEqual(sent(), []);
    await page.click('textbox', 'Legenda');
    await page.type('A ilh');
    // macOS can use the press to correct the caption: the page gets the correction and the release.
    await correctAndChoose(page, 'a', 'mapa.txt', ['mouseup']);
    await until('the other caption', async () => (await caption(page)) === '');
    await page.type('O map');
    await correctAndChoose(page, 'a', 'ilha.png', [
      'mousedown',
      'mouseup',
      'click',
    ]);
    await until(
      'the first caption',
      async () => (await caption(page)) === 'A ilha',
    );
    // A click on the file already shown leaves the keyboard in its caption.
    await page.click('button', 'ilha.png');
    assert.equal(
      await page.run(() => document.activeElement?.getAttribute('aria-label')),
      'Legenda',
    );
    await page.click('button', 'Enviar 2');
    await until('the document to be delivered', async () => {
      const row = await lastRow(page);
      return row?.text.includes('mapa.txt') && row.tick === 'Entregue';
    });
    const [photo, paper, ...more] = sent();
    assert.deepEqual(more, []);
    assert.deepEqual(
      [photo!.kind, photo!.mime, photo!.caption, photo!.width, photo!.height],
      ['image', 'image/jpeg', 'A ilha', 1600, 800],
    );
    assert.deepEqual(
      [paper!.kind, paper!.fileName, paper!.caption],
      ['document', 'mapa.txt', 'O mapa'],
    );

    // Another chat can be opened meanwhile. Back, the files have the keyboard.
    await choose(page, 'Escolher: Documento', ['carta.txt']);
    await page.find('button', 'Enviar 1');
    await openChat(page, 'Clube do Balão');
    await page.type('Oi');
    await openChat(page, 'Capitão Cenoura');
    await page.type('De ontem');
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'De ontem',
    );
    // With room for the panel beside the conversation.
    await page.resize(1300, 800);
    // A file that comes while the person writes elsewhere does not take the keyboard: the next
    // Enter would send it.
    await page.click('button', 'Buscar na conversa');
    await page.type('ma');
    await choose(page, 'Escolher: Fotos e vídeos', ['praia.png']);
    await page.see('1 foto e 1 documento');
    await page.type('pa');
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'mapa',
    );
    assert.equal(sent().length, 2);
    // Closed, the panel gives the keyboard to the caption, and Esc is for the files.
    await page.press('Escape');
    await until('the caption to have the keyboard', () =>
      page.run(
        () => document.activeElement?.getAttribute('aria-label') === 'Legenda',
      ),
    );
    await page.press('Escape');
    await page.see('Descartar os 2 arquivos?');
    // Enter is for the question, also after a click on the file shown: it does not send.
    await page.click('button', 'carta.txt');
    await page.press('Enter');
    await page.see('Descartar os 2 arquivos?');
    assert.equal(sent().length, 2);
    await page.click('button', 'Descartar');
    await page.gone('textbox', 'Legenda');

    // WhatsApp does not get the next one: it goes again only on a click, as a new one.
    await account.order('not-uploaded');
    await choose(page, 'Escolher: Documento', ['bilhete.txt']);
    await page.click('button', 'Enviar 1');
    await page.see('Não enviada:');
    assert.equal(sent().length, 3);
    await page.click('button', 'Descartar');
    await page.gone('button', 'Descartar');
    assert.equal(sent().length, 3);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send-media'] },
);

scenario(
  'a file that is dropped or pasted waits for a click',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const give = (kind: 'dragenter' | 'drop' | 'paste') =>
      page.run((kind) => {
        const given = new DataTransfer();
        given.items.add(new File(['oi'], `${kind}.txt`, { type: 'text/csv' }));
        const target = document.querySelector('textarea')!;
        const options = { bubbles: true, cancelable: true };
        target.dispatchEvent(
          kind === 'paste'
            ? new ClipboardEvent(kind, { ...options, clipboardData: given })
            : new DragEvent(kind, { ...options, dataTransfer: given }),
        );
      }, kind);
    await give('dragenter');
    await page.see('Solte aqui para anexar');
    await give('drop');
    await page.see('Enviar para Capitão Cenoura');
    await page.see('drop.txt');
    assert.ok(!(await page.sees('Solte aqui para anexar')));
    await give('paste');
    await page.see('2 documentos');
    assert.deepEqual(account.actions, []);
    await page.press('Escape');
    await page.see('Descartar os 2 arquivos?');
    await page.click('button', 'Descartar');
    await page.gone('button', 'Enviar 2');
    assert.deepEqual(account.actions, []);
  },
);
