import assert from 'node:assert/strict';
import { openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

type Given = [name: string, content: string | number[]];

/** Sends invented files, which the fictional server then gives back as they were. */
async function send(page: Page, files: Given[]): Promise<void> {
  await page.run((files) => {
    const given = new DataTransfer();
    for (const [name, content] of files)
      given.items.add(
        new File(
          [typeof content === 'string' ? content : Uint8Array.from(content)],
          name,
        ),
      );
    document
      .querySelector('textarea')!
      .dispatchEvent(
        new DragEvent('drop', { bubbles: true, dataTransfer: given }),
      );
  }, files);
  await until('the files', () =>
    page.run(
      (count) => document.querySelectorAll('.files .take-out').length === count,
      files.length,
    ),
  );
  await page.click('button', 'Enviar');
}

/** Opens a file with a click on its card. */
async function open(page: Page, name: string) {
  await page.click('button', new RegExp(`^Abrir ${name}`));
  return page.find('dialog', name);
}

async function close(page: Page): Promise<void> {
  await page.press('Escape');
  await page.gone('dialog', /./);
}

/** Waits for what is read to be at its start or its end: the web view takes a moment to go there. */
const isAt = (page: Page, place: 'start' | 'end') =>
  until(`its ${place}`, () =>
    page.run((place) => {
      const { scrollTop, scrollHeight, clientHeight } =
        document.querySelector('.desk, .cells')!;
      const room = scrollHeight - clientHeight;
      return room > 1000 && scrollTop === (place === 'end' ? room : 0);
    }, place),
  );

scenario(
  'a text and a CSV open over the window as letters only, scroll with the keys, and say what is not there',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 850);
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const page1 = '<img src=x onerror="document.title=1"> https://a.invalid\n';
    const columns = Array.from({ length: 30 }, (_, at) => `coluna ${at}`);
    await send(page, [
      ['pagina.txt', page1 + 'Uma linha.\n'.repeat(200)],
      // "maçã" in Windows-1252, and a line inside quotes.
      [
        'frutas.csv',
        [
          ...[...`${columns.join(';')}\nma`].map((one) => one.charCodeAt(0)),
          ...[0xe7, 0xe3],
          ...[...`;"doce; e\nbom"\n${'a;b\n'.repeat(100)}`].map((one) =>
            one.charCodeAt(0),
          ),
        ],
      ],
      ['falso.txt', [0x4d, 0x5a, 0, 1, 2]],
      ['longo.txt', 'Uma linha.\n'.repeat(60_000)],
    ]);

    const text = await open(page, 'pagina.txt');
    await page.see('Uma linha.', text);
    // Neither a picture nor a link.
    assert.equal(
      await page.run(
        (viewer) => viewer.querySelectorAll('img, a, iframe').length,
        text,
      ),
      0,
    );
    await page.press('End');
    await isAt(page, 'end');
    // Also after a button around it took the keyboard.
    await page.run(() =>
      document.querySelector<HTMLElement>('.viewer header button')!.focus(),
    );
    await page.press('Home');
    await isAt(page, 'start');
    // Each key counts, also one that comes right after another.
    await page.press('End');
    await page.press('Home');
    await page.press('PageDown');
    await page.press('PageDown');
    await until('the way of every key', () =>
      page.run(() => {
        const { scrollTop, clientHeight } = document.querySelector('.desk')!;
        return Math.abs(scrollTop - 1.8 * clientHeight) < 2;
      }),
    );
    await page.press('Control', 'a');
    assert.equal(
      await page.run(() => getSelection()!.toString().trim().split('\n')[0]),
      page1.trim(),
    );
    await close(page);

    const table = await open(page, 'frutas.csv');
    await page.see('maçã', table);
    const [head, cells] = await page.run(
      (viewer) => [
        viewer.querySelectorAll('th').length,
        viewer.querySelectorAll('td')[1]!.textContent,
      ],
      table,
    );
    assert.deepEqual([head, cells], [30, 'doce; e\nbom']);
    await page.press('ArrowRight');
    await until('the side', () =>
      page.run(() => document.querySelector('.cells')!.scrollLeft > 0),
    );
    await page.press('End');
    await isAt(page, 'end');
    // The first row stays at the top.
    assert.ok(
      await page.run(() => {
        const top = (one: string) =>
          document.querySelector(one)!.getBoundingClientRect().top;
        return Math.abs(top('.cells') - top('.cells th')) < 1;
      }),
    );
    await close(page);

    const refused = await open(page, 'falso.txt');
    await page.see('Não é um arquivo de texto.', refused);
    await close(page);
    const long = await open(page, 'longo.txt');
    await page.see('Só o começo está aqui: 500 kB de 660 kB.', long);
    await close(page);
    assert.equal(account.actions.length, 4);
  },
  { actions: ['send-media'] },
);
