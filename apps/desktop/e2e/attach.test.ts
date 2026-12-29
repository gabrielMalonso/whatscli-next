import assert from 'node:assert/strict';
import { lastRow, openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The system's dialog cannot be used from here, so the files come as if it had given them. */
const choose = (page: Page, input: string, files: readonly string[]) =>
  page.run(
    (input, files) => {
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width: 2000, height: 1000 });
      const photo = atob(canvas.toDataURL('image/png').split(',')[1]!);
      const bytes = Uint8Array.from(photo, (byte) => byte.charCodeAt(0));
      const given = new DataTransfer();
      for (const name of files)
        given.items.add(
          name.endsWith('.png')
            ? new File([bytes], name, { type: 'image/png' })
            : new File([`de ${name}`], name, { type: 'text/plain' }),
        );
      const box = document.querySelector<HTMLInputElement>(
        `input[aria-label="${input}"]`,
      )!;
      box.files = given.files;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    },
    input,
    files,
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
    await page.type('A ilha');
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
      ['document', 'mapa.txt', undefined],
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
