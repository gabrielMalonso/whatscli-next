import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  draft,
  lastRow,
  openChat,
  position,
  scrollUp,
  staysAt,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { choose } from './support/files.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The names of the files in the text box, once they are ready. */
const waiting = (page: Page): Promise<string[]> =>
  page.run(() =>
    [...document.querySelectorAll('.files .take-out')].map((button) =>
      button.getAttribute('aria-label')!.replace('Tirar ', ''),
    ),
  );

scenario(
  'a photo and a document wait in the text box, leave with one text, and a failure waits',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const sent = () => account.actions;
    await openChat(page, 'Capitão Cenoura');
    const files = (names: string[]) =>
      until(`the files ${names}`, async () =>
        isDeepStrictEqual(await waiting(page), names),
      );
    const typed = () =>
      page.run(() => (document.activeElement as HTMLInputElement).value);

    await page.click('button', 'Anexar');
    await page.find('menuitem', 'Fotos e vídeos');
    await page.press('Escape');
    // While older messages are read, they stay where they are.
    await scrollUp(page);
    const reading = (await position(page))!;
    await page.type('A ');
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await choose(page, 'Escolher: Documento', ['mapa.txt', 'foto.png']);
    await files(['ilha.png', 'mapa.txt', 'foto.png']);
    await staysAt(page, reading);
    // What can carry the place where it was taken says so, in words.
    await page.see('pode levar o lugar');
    await page.click('button', 'Tirar foto.png');
    await files(['ilha.png', 'mapa.txt']);
    assert.ok(!(await page.sees('pode levar o lugar')));
    // A photo is seen large, and the box has the keyboard again.
    await page.click('button', 'Ver ilha.png');
    await page.find('dialog', 'ilha.png');
    await page.press('Escape');
    await page.gone('dialog', 'ilha.png');
    // Choosing sent nothing, and it was seen on screen before the key that sends.
    assert.deepEqual(sent(), []);
    await page.click('textbox', 'Mensagem');
    await page.type('ilha');
    assert.equal(await typed(), 'A ilha');
    await page.press('Enter');
    await until('the document to be delivered', async () => {
      const row = await lastRow(page);
      return row?.text.includes('mapa.txt') && row.tick === 'Entregue';
    });
    assert.equal(await draft(page), '');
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

    // Another chat can be opened meanwhile. Back, the files and the text are there.
    await choose(page, 'Escolher: Documento', ['carta.txt']);
    await files(['carta.txt']);
    await page.type('De');
    await openChat(page, 'Clube do Balão');
    assert.deepEqual(await waiting(page), []);
    await page.type('Oi');
    await openChat(page, 'Capitão Cenoura');
    await files(['carta.txt']);
    await page.type(' ontem');
    assert.equal(await typed(), 'De ontem');
    // With room for the panel beside the conversation.
    await page.resize(1300, 800);
    // A file that comes while the person writes elsewhere does not take the keyboard: the next
    // Enter would send it.
    await page.click('button', 'Buscar na conversa');
    await page.type('ma');
    await choose(page, 'Escolher: Fotos e vídeos', ['praia.png']);
    await files(['carta.txt', 'praia.png']);
    await page.type('pa');
    assert.equal(await typed(), 'mapa');
    assert.equal(sent().length, 2);
    await page.press('Escape');
    await page.click('button', 'Tirar carta.txt');
    await page.click('button', 'Tirar praia.png');
    await files([]);
    // The text is not theirs.
    assert.equal(await draft(page), 'De ontem');
    await page.press('Control', 'a');
    await page.press('Delete');

    // WhatsApp does not get the next one: it goes again only on a click, as a new one.
    await account.order('not-uploaded');
    await choose(page, 'Escolher: Documento', ['bilhete.txt']);
    await files(['bilhete.txt']);
    await page.type('Leia');
    await page.click('button', 'Enviar');
    await page.see('Não enviada:');
    assert.equal(sent().length, 3);
    assert.equal(await draft(page), '');
    // Given up, its text is in the box again, and nowhere else.
    await page.click('button', 'Descartar');
    await page.gone('button', 'Descartar');
    assert.equal(await draft(page), 'Leia');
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
    await page.see('drop.txt');
    assert.ok(!(await page.sees('Solte aqui para anexar')));
    await give('paste');
    await page.see('paste.txt');
    assert.deepEqual(await waiting(page), ['drop.txt', 'paste.txt']);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'no audio takes a text, which goes as a message of its own, once, with the answer',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.receive('Capitão', 'Que música é essa?');
    await openChat(page, 'Capitão Cenoura');
    await page.rightClick(await wordsOf(page, 'Que música é essa?'));
    await page.click('menuitem', 'Responder');
    await choose(page, 'Escolher: Áudio', ['cantiga.mp3']);
    await until('the audio', async () => (await waiting(page)).length === 1);
    await page.type('esta aqui');
    await page.press('Enter');
    await page.press('Enter');
    await until('both to leave', () => account.actions.length === 2);
    await until('the audio to be delivered', async () => {
      return (await lastRow(page))?.tick === 'Entregue';
    });
    assert.deepEqual(
      account.actions
        .map(({ command, text, caption, quote }) => [
          command,
          text ?? caption,
          !!quote,
        ])
        .sort(),
      [
        ['send', 'esta aqui', true],
        ['send-media', undefined, false],
      ],
    );
    assert.equal(await draft(page), '');
  },
  { actions: ['send', 'send-media'] },
);
