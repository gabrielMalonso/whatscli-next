import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { goTo, messageWith, openChat } from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import {
  book,
  broken,
  foreign,
  giant,
  locked,
  scan,
  trap,
} from './support/pdf.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';
import type { World } from './support/world.ts';

/** Opens a PDF with these bytes, over the message of an invented one, in a window of this width. */
async function open(
  world: World,
  page: Page,
  bytes: Buffer,
  width?: number,
): Promise<Element> {
  world.accounts[0].fileIs(bytes);
  // Another chat lets go of the file that was here.
  await openChat(page, 'Clube do Balão');
  await goTo(page, 'Mostruário de Mensagens', 'Só o celular ainda tem este');
  const card = await messageWith(page, 'relatorio-ficticio');
  if (width) await page.resize(width, 850);
  await page.click('button', /^Abrir relatorio/, card);
  return page.find('dialog', /^relatorio-ficticio/);
}

const close = async (page: Page) => {
  await page.press('Escape');
  await page.gone('dialog', /./);
};

/** What is drawn of the document, and of the small pages. */
const drawn = (page: Page) =>
  page.run(() => {
    const area = document.querySelector('.pages') ?? document.body;
    const middle = area.getBoundingClientRect();
    const all = [...document.querySelectorAll('.viewer canvas')];
    return {
      canvases: all.length,
      pixels: all.reduce((sum, one) => {
        const { width, height } = one as HTMLCanvasElement;
        return sum + width * height;
      }, 0),
      pages: [...area.querySelectorAll('[role=img]')].flatMap((sheet) => {
        const canvas = sheet.querySelector('canvas');
        const { left, top, width, height } = sheet.getBoundingClientRect();
        if (!canvas) return [];
        // As the eye sees it: how much of it is not white.
        const small = document.createElement('canvas');
        small.width = small.height = 64;
        const pen = small.getContext('2d')!;
        pen.drawImage(canvas, 0, 0, 64, 64);
        const { data } = pen.getImageData(0, 0, 64, 64);
        let ink = 0;
        for (let at = 0; at < data.length; at += 4)
          if (data[at]! + data[at + 1]! + data[at + 2]! < 720) ink++;
        return [
          {
            name: sheet.ariaLabel,
            ink: ink / 4096,
            left: left - middle.left,
            top: top - middle.top,
            width,
            height,
            sharp: canvas.width / width,
          },
        ];
      }),
      width: area.clientWidth,
      height: area.clientHeight,
    };
  });
type Sheet = Awaited<ReturnType<typeof drawn>>['pages'][number];

/** A page of the document, once it is still, and drawn as large as it is. */
async function sheet(page: Page, number: number): Promise<Sheet> {
  let found: Sheet | undefined;
  await until(`page ${number}, drawn`, async () => {
    if (await page.run(() => document.getAnimations().length > 0)) return false;
    found = (await drawn(page)).pages.find(
      ({ name, sharp }) =>
        name === `Página ${number}` && Math.abs(sharp - 1) < 0.02,
    );
    return found !== undefined;
  });
  return found!;
}
const near = (one: number, other: number, by = 2) =>
  assert.ok(Math.abs(one - other) <= by, `${one} is not near ${other}`);

scenario(
  'a PDF is read, enlarged and turned with the mouse and the keyboard, and only what is near is drawn',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const fonts = () => page.run(() => document.fonts.size);
    const own = await fonts();
    const viewer = await open(world, page, book(300));
    await page.see('1 de 300', viewer);
    const first = await sheet(page, 1);
    assert.ok(first.ink > 0.3);
    // The size of the paper, in the middle.
    near(first.width, 794);
    near(first.left, (await drawn(page)).width - first.left - first.width);

    // The keys, from the first moment.
    await page.press('End');
    await page.see('300 de 300', viewer);
    await sheet(page, 300);
    // Each key counts, also one that comes right after another.
    await page.press('Home');
    await page.press('PageDown');
    await page.press('PageDown');
    await page.see('2 de 300', viewer);
    // The keys are still of the pages after a click on a button.
    await page.click('button', 'Miniaturas', viewer);
    await page.press(' ');
    await page.press(' ');
    await page.see('3 de 300', viewer);
    // Also one that comes as the pages get another room, which keeps the place.
    const [from, to] = await page.run(async () => {
      const area = document.querySelector('.pages')!;
      const from = area.scrollTop;
      const button = document.querySelector<HTMLElement>(
        '.viewer button[aria-label="Miniaturas"]',
      )!;
      await new Promise<void>((done) => {
        const { clientWidth } = area;
        const observer = new ResizeObserver(() => {
          // The first time is only because it starts to look.
          if (area.clientWidth === clientWidth) return button.click();
          observer.disconnect();
          area.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }),
          );
          setTimeout(done, 300);
        });
        observer.observe(area);
      });
      return [from, area.scrollTop];
    });
    assert.ok(to - from > 600, `${from} to ${to}`);

    const small = await page.find('group', 'Miniaturas');
    await page.find('button', 'Página 3', small);
    await page.press('End');
    const last = await page.find('button', 'Página 300', small);
    await until('its mark', () =>
      page.run((leaf) => leaf.ariaCurrent === 'true', last),
    );
    await page.click('button', 'Página 298', small);
    await page.see('298 de 300', viewer);
    near((await sheet(page, 298)).top, 8);

    // What passed is gone: a page of this size has 0.9 million pixels.
    const { canvases, pixels } = await drawn(page);
    assert.ok(canvases < 40 && pixels < 6e6, `${canvases}, ${pixels}`);

    // The other size that fits, and back.
    await page.click('button', '100%', viewer);
    const wide = await sheet(page, 298);
    near(wide.width, (await drawn(page)).width - 32);
    await page.press('Control', '0');
    await page.see('100%', viewer);
    // It has that size already, and nothing goes back to this place later.
    await page.press('Control', '0');
    await page.click('button', 'Página 297', small);
    await page.see('297 de 300', viewer);
    await page.click('button', 'Miniaturas', viewer);
    await page.gone('group', 'Miniaturas');
    await page.see('297 de 300', viewer);

    // What is under the mouse stays there, once the page is in the middle again without the column.
    let before = await sheet(page, 297);
    await until('the page in the middle', async () => {
      before = await sheet(page, 297);
      const { width } = await drawn(page);
      return Math.abs(2 * before.left + before.width - width) < 2;
    });
    const mouse = { x: before.left + 200, y: 300 };
    const part = (one: Sheet) => ({
      x: (mouse.x - one.left) / one.width,
      y: (mouse.y - one.top) / one.height,
    });
    const area = await page.find('region', 'Páginas');
    await page.run(
      (area, x, y) => {
        const { left, top } = area.getBoundingClientRect();
        for (let step = 0; step < 8; step++)
          area.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: -40,
              ctrlKey: true,
              clientX: left + x,
              clientY: top + y,
              bubbles: true,
              cancelable: true,
            }),
          );
      },
      area,
      mouse.x,
      mouse.y,
    );
    let large = before;
    await until('it, larger and sharp', async () => {
      large = await sheet(page, 297);
      return large.width > 2.5 * before.width;
    });
    near(part(large).x, part(before).x, 0.005);
    near(part(large).y, part(before).y, 0.005);

    // Never more than one canvas can take, also at the largest.
    for (let step = 0; step < 5; step++) await page.press('Control', '+');
    await page.see('500%', viewer);
    await until('the largest', async () => {
      const { pages } = await drawn(page);
      return pages.some(({ sharp }) => sharp > 0.8 && sharp < 0.95);
    });
    assert.ok((await drawn(page)).pixels <= 2 * 2 ** 24);

    await page.press('Control', '0');
    await page.click('button', 'Girar', viewer);
    const turned = await sheet(page, 297);
    assert.ok(turned.width > turned.height);
    assert.ok(turned.ink > 0.3);
    await close(page);
    await until('nothing of it left', () =>
      page.run(() => document.querySelector('canvas, .pages') === null),
    );
    assert.ok(own > 0);
    await until('its fonts gone', async () => (await fonts()) === own);
  },
);

scenario(
  'a PDF from anybody opens no site and runs nothing, and one that does not open says so',
  async (world) => {
    const asked: string[] = [];
    const site = createServer(({ url }, answer) => {
      asked.push(url!);
      answer.end();
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    const { port } = site.address() as AddressInfo;
    try {
      const page = await world.open();
      await page.resize(960, 850);
      await page.run(() => {
        const refused: string[] = [];
        Object.assign(window, { refused });
        document.addEventListener('securitypolicyviolation', (event) =>
          refused.push(`${event.violatedDirective} ${event.blockedURI}`),
        );
      });
      let viewer = await open(world, page, trap(`http://127.0.0.1:${port}`));
      const { left, top } = await sheet(page, 1);
      const before = await page.run(() => location.href);
      const area = await page.run(() => {
        const { x, y } = document
          .querySelector('.pages')!
          .getBoundingClientRect();
        return { x, y };
      });
      await page.clickAt(area.x + left + 300, area.y + top + 300);
      // A click on a page closes nothing either.
      await page.see('1 de 1', viewer);
      assert.equal(await page.run(() => location.href), before);
      assert.equal(
        await page.run(
          () => document.querySelectorAll('.viewer :is(a, input)').length,
        ),
        0,
      );
      await close(page);

      viewer = await open(world, page, locked());
      await page.see('Este PDF pede uma senha.', viewer);
      // At the top, and beside the words.
      assert.equal((await page.all('button', /^Baixar /, viewer)).length, 2);
      await close(page);
      viewer = await open(world, page, broken());
      await page.see('O PDF não abriu.', viewer);
      await close(page);

      // Scanned pages, from the files that come only for them.
      viewer = await open(world, page, scan());
      assert.ok((await sheet(page, 1)).ink > 0.1);
      assert.ok((await sheet(page, 2)).ink > 0.5);
      const partial = 'Parte deste PDF não aparece aqui.';
      assert.equal(await page.sees(partial, viewer), false);
      await close(page);
      // What cannot be drawn is never only a blank page.
      for (const bytes of [giant(), foreign()]) {
        viewer = await open(world, page, bytes);
        await page.see(partial, viewer);
        await close(page);
      }
      assert.deepEqual(asked, []);
      assert.deepEqual(
        await page.run(
          () => (window as unknown as { refused: string[] }).refused,
        ),
        [],
      );
    } finally {
      site.close();
    }
  },
);

scenario(
  'the small pages of a PDF are there where they fit, until the person says otherwise',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const isThere = async () =>
      (await page.all('group', 'Miniaturas')).length === 1;
    /** Where the paper is in each frame, without its movement, and what is drawn first. */
    await page.run(() => {
      const seen = { places: [] as string[], first: '' };
      Object.assign(window, { seen });
      const look = () => {
        const sheet = document.querySelector<HTMLElement>('.pages [data-page]');
        const area = document.querySelector<HTMLElement>('.pages');
        if (sheet && area) {
          const { offsetLeft, offsetWidth } = sheet;
          const place = `${area.offsetLeft + offsetLeft}, ${offsetWidth}`;
          if (seen.places.at(-1) !== place) seen.places.push(place);
          seen.first ||=
            document.querySelector('.viewer canvas')?.closest('.pages, .leaves')
              ?.className ?? '';
        }
        requestAnimationFrame(look);
      };
      look();
    });
    let viewer = await open(world, page, book(3));
    await page.find(
      'button',
      'Página 3',
      await page.find('group', 'Miniaturas'),
    );
    await sheet(page, 1);
    await until('the small ones, drawn', () =>
      page.run(() => document.querySelectorAll('.leaves canvas').length === 3),
    );
    const { places, first, blank, paper } = await page.run(() => {
      const placeOf = (one: string) => {
        const { left, width } = document
          .querySelector(one)!
          .getBoundingClientRect();
        return { left, width };
      };
      return {
        ...(window as unknown as { seen: { places: string[]; first: string } })
          .seen,
        blank: placeOf('.viewer .blank'),
        paper: placeOf('.pages [data-page]'),
      };
    });
    // From the first drawing, where the blank paper was, and before the small ones.
    assert.equal(places.length, 1, places.join('; '));
    near(blank.left, paper.left);
    near(blank.width, paper.width);
    assert.equal(first, 'pages');
    await page.press('End');
    await page.see('3 de 3', viewer);

    // They follow the window.
    await page.resize(700, 850);
    await page.gone('group', 'Miniaturas');
    await page.resize(1100, 850);
    await page.find('group', 'Miniaturas');
    // Closed, they stay so.
    await page.click('button', 'Miniaturas', viewer);
    await page.gone('group', 'Miniaturas');
    await page.resize(700, 850);
    await page.resize(1100, 850);
    await sheet(page, 3);
    assert.equal(await isThere(), false);
    await close(page);

    // The next one begins again. In a narrow window it is without them, and opened they stay.
    viewer = await open(world, page, book(3), 700);
    await sheet(page, 1);
    assert.equal(await isThere(), false);
    await page.click('button', 'Miniaturas', viewer);
    await page.find('group', 'Miniaturas');
    await page.resize(1100, 850);
    await page.resize(700, 850);
    await sheet(page, 1);
    assert.equal(await isThere(), true);
    await close(page);
    await page.resize(1100, 850);

    // Of one page there is nowhere to go.
    viewer = await open(world, page, book(1));
    await sheet(page, 1);
    assert.equal(await isThere(), false);
    await page.click('button', 'Miniaturas', viewer);
    await page.find('group', 'Miniaturas');
    await close(page);
  },
);

type Point = { x: number; y: number };
/** Where some words of a page are in the window: just inside their first letter, and their last. */
async function wordsAt(
  page: Page,
  number: number,
  words: string,
): Promise<{ from: Point; to: Point }> {
  let found: { from: Point; to: Point } | null = null;
  await until(`"${words}" over page ${number}`, async () => {
    found = await page.run(
      (number, words) => {
        const sheet = document.querySelector(
          `.pages [role=img][aria-label="Página ${number}"]`,
        );
        const span = [...(sheet?.querySelectorAll('.words > span') ?? [])].find(
          (one) => one.textContent.includes(words),
        );
        if (!span) return null;
        const start = span.textContent.indexOf(words);
        const middleOf = (at: number) => {
          const range = document.createRange();
          range.setStart(span.firstChild!, at);
          range.setEnd(span.firstChild!, at + 1);
          return range.getBoundingClientRect();
        };
        const first = middleOf(start);
        const last = middleOf(start + words.length - 1);
        const x = last.x + last.width / 2 - first.x - first.width / 2;
        const y = last.y + last.height / 2 - first.y - first.height / 2;
        // Along the line, which can go down when the page is turned.
        const length = Math.hypot(x, y);
        const past = (box: DOMRect, by: number) => ({
          x: box.x + box.width / 2 + (x / length) * by,
          y: box.y + box.height / 2 + (y / length) * by,
        });
        const far = (box: DOMRect) =>
          (Math.abs(x) > Math.abs(y) ? box.width : box.height) * 0.45;
        return { from: past(first, -far(first)), to: past(last, far(last)) };
      },
      number,
      words,
    );
    return found !== null;
  });
  return found!;
}
async function drag(page: Page, from: Point, ...to: Point[]): Promise<void> {
  await page.point(from, 'down');
  for (const place of to) await page.point(place);
  await page.point(to.at(-1)!, 'up');
}
/** What Ctrl+C gives. */
async function copied(page: Page): Promise<string | null> {
  await page.run(() => {
    Object.assign(window, { copied: null });
    addEventListener(
      'copy',
      ({ clipboardData }) =>
        Object.assign(window, { copied: clipboardData!.getData('text/plain') }),
      { once: true },
    );
  });
  await page.press('Control', 'c');
  return page.run(
    () => (window as unknown as { copied: string | null }).copied,
  );
}
const line = (number: number) =>
  `Linha ${number}: estas palavras são inventadas, e não falam de ninguém.`;

scenario(
  'the words of a PDF are selected with the mouse and copied, also enlarged, turned and over two pages',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const viewer = await open(world, page, book(8));
    const lines = async () => {
      const { from } = await wordsAt(page, 1, line(2));
      const { to } = await wordsAt(page, 1, line(3));
      return { from, to };
    };
    const both = `${line(2)}\n${line(3)}`;
    let { from, to } = await lines();
    assert.equal(
      await page.run(
        (x, y) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
        from.x,
        from.y,
      ),
      'text',
    );
    // Between the two lines, and past the end of the last one, there are no words.
    await drag(page, from, { x: to.x + 60, y: (from.y + to.y) / 2 }, to);
    assert.equal(await copied(page), both);
    await drag(page, from, { x: to.x + 60, y: to.y });
    assert.equal(await copied(page), both);

    // It is still there after another size, and the keys go on.
    await page.press('Control', '+');
    await page.press('PageDown');
    await page.see('125%', viewer);
    assert.equal(await copied(page), both);
    await page.press('Home');
    await sheet(page, 1);
    ({ from, to } = await lines());
    // Backwards, too.
    await drag(page, to, from);
    assert.equal(await copied(page), both);

    await page.press('Control', '0');
    await page.click('button', 'Girar', viewer);
    const turned = await sheet(page, 1);
    assert.ok(turned.width > turned.height);
    await page.press('Home');
    ({ from, to } = await lines());
    assert.ok(Math.abs(from.x - to.x) < Math.abs(from.y - to.y));
    await drag(page, from, to);
    assert.equal(await copied(page), both);
    for (let step = 0; step < 3; step++)
      await page.click('button', 'Girar', viewer);

    // From one page to the next, with nothing but the app between them.
    for (let step = 0; step < 3; step++) await page.press('Control', '-');
    await page.press('Home');
    await sheet(page, 2);
    ({ from } = await wordsAt(page, 1, line(14)));
    ({ to } = await wordsAt(page, 2, 'Clube do Balão'));
    await drag(page, from, { x: from.x, y: (from.y + to.y) / 2 }, to);
    const over = `${line(14)}\nClube do Balão`;
    assert.equal(await copied(page), over);
    // The first page stays for as long as something in it is selected.
    await page.press('End');
    await page.see('8 de 8', viewer);
    await sheet(page, 8);
    assert.equal(await copied(page), over);
    const letGo = await page.hold('Shift');
    ({ to } = await wordsAt(page, 8, 'página 8'));
    await page.clickAt(Math.round(to.x), Math.round(to.y));
    await letGo();
    await page.press('Control', 'c');
    await page.press('Control', 'f');
    const input = await page.find('searchbox', 'Buscar no documento');
    // The pages between are read first, so it comes a little later.
    let pasted = '';
    await until('all that was selected, from the clipboard', async () => {
      await page.press('Control', 'a');
      await page.press('Control', 'v');
      pasted = await page.run(
        (input) => (input as HTMLInputElement).value,
        input,
      );
      return pasted.includes(line(14));
    });
    assert.ok(pasted.startsWith(line(14)), pasted);
  },
);

scenario(
  'the words of a PDF are looked for, and the page goes to each place where they are',
  async (world) => {
    const page = await world.open();
    await page.resize(1100, 850);
    const viewer = await open(world, page, book(300));
    await sheet(page, 1);
    const marks = () =>
      page.run(() => {
        const [one] = CSS.highlights.get('pdf-current') ?? [];
        const { top = -1 } =
          one instanceof Range ? one.getBoundingClientRect() : {};
        return {
          found: CSS.highlights.get('pdf-found')?.size ?? 0,
          current: one instanceof Range ? one.toString() : null,
          isSeen: top > 56 && top < innerHeight - 120,
        };
      });
    await page.press('Control', 'f');
    await page.find('searchbox', 'Buscar no documento');
    // Neither the accents nor the case, and through what the PDF writes apart. A space is written.
    await page.type('balao, pagina 25');
    await page.see('1 de 11', viewer);
    await page.see('25 de 300', viewer);
    await until('its mark', async () => {
      const { current, isSeen } = await marks();
      return isSeen && current === 'Balão, página 25';
    });
    await page.press('Enter');
    await page.see('2 de 11', viewer);
    await page.see('250 de 300', viewer);
    await until('the mark of the next one', async () => (await marks()).isSeen);
    await page.press('Shift', 'Enter');
    await page.see('1 de 11', viewer);
    await page.click('button', 'Resultado anterior', viewer);
    await page.see('11 de 11', viewer);
    await page.see('259 de 300', viewer);

    // The only one is the next one too, for who scrolled away from it.
    await page.press('Control', 'f');
    await page.type('pagina 137');
    await page.see('137 de 300', viewer);
    await page.press('PageDown');
    await page.press('PageDown');
    await page.see('138 de 300', viewer);
    await page.press('Enter');
    await page.see('137 de 300', viewer);

    // All of those of a page are marked, and one of them more.
    await page.press('Control', 'f');
    await page.type('inventadas');
    await page.see('de 4.200', viewer);
    await until('every mark', async () => (await marks()).found >= 13);
    await page.press('Control', 'f');
    await page.type('capivara');
    await page.see('Nada encontrado', viewer);

    // Esc leaves the search, and only the next one the PDF.
    await page.press('Escape');
    await page.gone('searchbox', 'Buscar no documento');
    await page.press('Home');
    await page.see('1 de 300', viewer);
    assert.deepEqual(await marks(), { found: 0, current: null, isSeen: false });
    await close(page);

    const scanned = await open(world, page, scan());
    await sheet(page, 1);
    await page.click('button', 'Buscar no documento', scanned);
    await page.type('capivara');
    await page.see('Este PDF não tem texto para buscar.', scanned);
  },
);
