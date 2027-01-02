import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  draft,
  delivered,
  openChat,
  position,
  scrollUp,
  staysAt,
  watchNewest,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { choose, chooseDocuments } from './support/files.ts';
import { book, locked } from './support/pdf.ts';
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
    await delivered(page, 'mapa');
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

const film = readFileSync(
  join(import.meta.dirname, '../crates/fictional-server/media/note.webm'),
);

scenario(
  'what waits is seen as it leaves, one after another, and only the send button sends',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await page.run(() => {
      const held = new Set<string>();
      Object.assign(window, { held });
      const { createObjectURL, revokeObjectURL } = URL;
      URL.createObjectURL = (blob) => {
        const url = createObjectURL.call(URL, blob);
        held.add(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        held.delete(url);
        revokeObjectURL.call(URL, url);
      };
    });
    const held = () =>
      page.run(() => (window as unknown as { held: Set<string> }).held.size);
    await page.type('Olha');
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await chooseDocuments(page, [
      { name: 'volta.webm', type: 'video/webm', bytes: film },
      { name: 'mapa.pdf', type: 'application/pdf', bytes: book(3) },
      { name: 'lista.csv', type: 'text/csv', bytes: 'fruta;caixas\nuva;3\n' },
      { name: 'secreto.pdf', type: 'application/pdf', bytes: locked() },
      { name: 'estranho.txt', type: 'text/plain', bytes: 'a\0b' },
      { name: 'mudo.mp4', type: 'video/mp4', bytes: '\0\0\0 ftypisom' },
      { name: 'contas.xlsx', bytes: 'PK' },
    ]);
    await until('all of them', async () => (await waiting(page)).length === 8);
    // The small photo of the text box.
    const before = await held();

    await page.click('button', 'Ver ilha.png');
    let viewer = await page.find('dialog', 'ilha.png');
    // The one that leaves, which is smaller than the one that was chosen.
    await until('the photo', () =>
      page.run(
        (viewer) =>
          viewer.querySelector<HTMLImageElement>('figure > img')
            ?.naturalWidth === 1600,
        viewer,
      ),
    );
    for (const name of [/^Baixar/, 'Ver na conversa', 'Enviar'])
      assert.deepEqual(await page.all('button', name, viewer), []);
    await page.click('button', 'Aumentar', viewer);
    await page.see('125%', viewer);

    await page.press('ArrowRight');
    viewer = await page.find('dialog', 'volta.webm');
    await page.click('button', /^Tocar o vídeo/, viewer);
    await until('the video to play', () =>
      page.run(() => {
        const video = document.querySelector('video');
        return !!video && !video.paused && video.currentTime > 0;
      }),
    );
    await page.press(' ');
    await page.find('button', 'Tocar', viewer);

    await page.click('button', 'Próxima', viewer);
    viewer = await page.find('dialog', 'mapa.pdf');
    await page.see('1 de 3', viewer);
    await until('its page, drawn', () =>
      page.run(() => document.querySelector('.pages canvas') !== null),
    );
    await page.find('group', 'Miniaturas');
    // The blank paper was where the page is, between the arrows too.
    await page.resize(960, 850);
    await until('the page where its blank paper was', () =>
      page.run(() => {
        const [blank, paper] = ['.blank', '.pages [data-page]'].map((one) =>
          document.querySelector(`.viewer ${one}`)!.getBoundingClientRect(),
        );
        return (
          Math.abs(blank!.left - paper!.left) < 2 &&
          Math.abs(blank!.width - paper!.width) < 2
        );
      }),
    );
    await page.resize(1100, 850);
    await page.press('End');
    await page.see('3 de 3', viewer);
    // The arrows are of what is written and of what is selected, and Esc of the search first.
    await page.press('Control', 'f');
    await page.type('pagina 2');
    await page.see('1 de 1', viewer);
    await page.see('2 de 3', viewer);
    await page.press('ArrowRight');
    await page.press('ArrowLeft');
    await page.type('1');
    await page.see('Nada encontrado', viewer);
    await page.press('Escape');
    await page.gone('searchbox', 'Buscar no documento');
    const isSelected = (wanted: boolean) =>
      until(`something selected: ${wanted}`, async () => {
        // Only what is over the page can be.
        if (wanted) await page.press('Control', 'a');
        return page.run(
          (wanted) => getSelection()!.toString().includes('Linha 3') === wanted,
          wanted,
        );
      });
    await isSelected(true);
    await page.press('ArrowRight');
    await page.find('dialog', 'mapa.pdf');
    await page.see('2 de 3', viewer);
    const { x, y } = await page.run(() => {
      const { left, top, width } = document
        .querySelector('.pages')!
        .getBoundingClientRect();
      return { x: Math.round(left + width / 2), y: Math.round(top + 300) };
    });
    await page.clickAt(x, y);
    await isSelected(false);
    await page.press('ArrowRight');
    await page.find('dialog', 'lista.csv');
    await page.press('ArrowLeft');
    await page.find('dialog', 'mapa.pdf');

    await page.click('button', 'Próxima');
    viewer = await page.find('dialog', 'lista.csv');
    await page.see('caixas', viewer);
    // Enter is of the button that was clicked, and sends nothing.
    await page.press('Enter');
    await page.find('dialog', 'secreto.pdf');
    await page.press('ArrowLeft');
    viewer = await page.find('dialog', 'lista.csv');
    await page.click('button', 'Tirar lista.csv', viewer);
    viewer = await page.find('dialog', 'secreto.pdf');
    const whole = 'Ao enviar, vai o arquivo inteiro.';
    await page.see('Este PDF pede uma senha.', viewer);
    await page.see(whole, viewer);
    await page.click('button', 'estranho.txt', viewer);
    viewer = await page.find('dialog', 'estranho.txt');
    await page.see('Não é um arquivo de texto.', viewer);
    await page.see(whole, viewer);
    await page.click('button', 'mudo.mp4', viewer);
    viewer = await page.find('dialog', 'mudo.mp4');
    await page.see('O vídeo não abriu.', viewer);
    await page.see(whole, viewer);
    // The last one: what does not open is not among them.
    await page.press('ArrowRight');
    await page.press('ArrowLeft');
    await page.find('dialog', 'estranho.txt');
    await page.press('Escape');
    await page.gone('dialog', /./);
    assert.deepEqual(await page.all('button', 'Ver contas.xlsx'), []);
    await until('nothing of them left', async () => (await held()) === before);
    assert.deepEqual(account.actions, []);

    // The text has the keyboard again, and what does not open leaves too.
    await page.type('!');
    assert.equal(await draft(page), 'Olha!');
    await page.press('Enter');
    await until('all to leave', () => account.actions.length === 7);
    assert.deepEqual(
      account.actions.map(({ kind, fileName, caption }) => [
        kind,
        fileName,
        caption,
      ]),
      [
        ['image', undefined, 'Olha!'],
        ['document', 'volta.webm', undefined],
        ['document', 'mapa.pdf', undefined],
        ['document', 'secreto.pdf', undefined],
        ['document', 'estranho.txt', undefined],
        ['document', 'mudo.mp4', undefined],
        ['document', 'contas.xlsx', undefined],
      ],
    );

    // Taken out from there, the only one closes it.
    await page.type('De novo');
    await choose(page, 'Escolher: Documento', ['carta.txt']);
    await page.click('button', 'Ver carta.txt');
    viewer = await page.find('dialog', 'carta.txt');
    await page.see('de carta.txt', viewer);
    await page.click('button', 'Tirar carta.txt', viewer);
    await page.gone('dialog', /./);
    assert.deepEqual(await waiting(page), []);
    await page.type('!');
    assert.equal(await draft(page), 'De novo!');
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
    await delivered(page);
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

scenario(
  'what leaves says how it goes, can be given up until it is whole, and keeps its size to the end',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    /** Of each file on its way, the oldest first. */
    const going = () =>
      page.run(() =>
        [...document.querySelectorAll('.entry [role=progressbar]')].map(
          (line) => ({
            name: line.ariaLabel,
            value: line.ariaValueNow,
            words: line.ariaValueText,
            height: line.closest<HTMLElement>('.bubble')!.offsetHeight,
            hint: line.closest<HTMLElement>('[title]')?.title,
            lights: document
              .getAnimations()
              .filter(
                (one) => (one as CSSAnimation).animationName === 'going-runs',
              ).length,
          }),
        ),
      );
    const send = async (count: number) => {
      await until(
        'the files',
        async () => (await waiting(page)).length === count,
      );
      await page.click('button', 'Enviar');
    };

    // As it goes up, it says how much of it left, which never goes back.
    await account.order('slow 0');
    await chooseDocuments(page, [
      { name: 'grande.bin', bytes: Buffer.alloc(3_000_000) },
    ]);
    await send(1);
    const values: number[] = [];
    await until('half of it', async () => {
      const [now] = await going();
      if (now?.value) values.push(Number(now.value));
      return values.at(-1)! > 40;
    });
    assert.deepEqual(
      values,
      values.toSorted((one, other) => one - other),
    );
    const [up] = await going();
    assert.equal(up!.name, 'Enviando');
    assert.match(up!.words!, /^[\d,]+ MB de 3,0 MB$/);
    assert.match(up!.hint!, /^grande\.bin\n.* de 3,0 MB$/);
    await page.click('button', 'Cancelar grande.bin');
    await until('it to go', async () => (await going()).length === 0);
    assert.ok(!(await page.sees('grande')));

    // WhatsApp does not answer: only what waits behind that one can be given up.
    await account.order('uncertain');
    const answer = account.holdAnswersTo('send-media', 1);
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await choose(page, 'Escolher: Áudio', ['cantiga.mp3']);
    await choose(page, 'Escolher: Documento', ['mapa.txt']);
    await send(3);
    await until(
      'the photo to be whole',
      async () => (await going())[0]?.name === 'Enviando ao WhatsApp',
    );
    const [photo, song, map] = await going();
    assert.deepEqual(
      [photo, song, map].map((one) => [one!.name, one!.value]),
      [
        ['Enviando ao WhatsApp', null],
        ['Na fila', '0'],
        ['Na fila', '0'],
      ],
    );
    assert.equal(photo!.hint, 'Enviando ao WhatsApp…');
    assert.deepEqual(await page.all('button', 'Cancelar'), []);
    // The light runs only where it is seen.
    await until('the light', async () => (await going())[0]!.lights === 1);
    await scrollUp(page);
    await until('no light', async () => (await going())[0]?.lights !== 1);
    // With the keyboard too.
    await page.run(() =>
      document
        .querySelector<HTMLElement>('[aria-label="Cancelar mapa.txt"]')!
        .focus({ preventScroll: true }),
    );
    await page.press('Enter');
    await page.gone('button', 'Cancelar mapa.txt');

    await account.order('normal');
    const sentSong = () =>
      page.run(() => {
        const songs = document.querySelectorAll<HTMLElement>(
          '.own .audio[aria-label="Áudio"]',
        );
        return [...songs].at(-1)?.closest<HTMLElement>('.bubble')!.offsetHeight;
      });
    answer();
    await page.see('Não confirmada. Confira no celular.');
    await until('the song', async () => (await sentSong()) === song!.height);

    // The message that the runtime lists takes its place as it is, and the photo is never gone.
    const seen = await watchNewest(page);
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await send(1);
    await until('the photo of the message', () =>
      page.run(
        () =>
          document.querySelector(
            '.entry:last-child [aria-label="Abrir a foto"] img:only-child',
          ) !== null,
      ),
    );
    await until('nothing left of the other', () =>
      page.run(() => !document.querySelector('.just-sent, .going')),
    );
    assert.deepEqual(await seen(), { heights: [photo!.height], bare: false });
    assert.equal(account.actions.length, 4);
  },
  { actions: ['send-media'] },
);
