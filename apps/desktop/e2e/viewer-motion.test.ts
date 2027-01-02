import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chooseDocuments } from './support/files.ts';
import { goTo, messageWith, openChat } from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { book } from './support/pdf.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';
import type { World } from './support/world.ts';

const chat = 'Mostruário de Mensagens';
const slowly = ({ preferences }: World) =>
  writeFileSync(preferences, '{ "pace": "loose" }', { mode: 0o600 });

/** The conversation, with nothing over it, and nothing in it hidden. */
const isAlone = (page: Page) =>
  until('only the conversation', () =>
    page.run(
      () =>
        !document.querySelector('.viewer, .photo-leaves, .leaving, canvas') &&
        [...document.querySelectorAll<HTMLElement>('.area *')].every(
          ({ style }) => !style.visibility,
        ),
    ),
  );

scenario(
  'what is read goes back to its card also before it is all there, and a second one opens over the first',
  async (world) => {
    slowly(world);
    world.accounts[0].fileIs(book(3));
    const page = await world.open();
    await page.resize(1200, 900);
    await goTo(page, chat, 'Só o celular ainda tem este');
    const card = await messageWith(page, 'relatorio-ficticio');
    const seen = await page.run(async (row) => {
      const frame = () =>
        new Promise((done) => requestAnimationFrame(() => done(null)));
      const button = row.querySelector<HTMLElement>('.opens')!;
      button.click();
      // Stopped on its way, however slow the machine is.
      const [growing] = document.querySelectorAll('.viewer .grows');
      for (const move of growing!.getAnimations()) {
        move.pause();
        move.currentTime = 40;
      }
      // Closed before anything of it was drawn, there is nothing to go back.
      await frame();
      const { transform: from, backgroundColor: paper } = getComputedStyle(
        growing!,
      );
      document
        .querySelector('.viewer')!
        .dispatchEvent(new Event('cancel', { cancelable: true }));
      const isClosed = !document.querySelector('dialog[open]');
      const back = document.querySelector('.photo-leaves > .lands')!;
      const to = getComputedStyle(back).transform;
      const color = getComputedStyle(back).backgroundColor;
      // Another one, before that ends.
      await frame();
      button.click();
      await frame();
      await frame();
      const pictures = document.querySelectorAll('.photo-leaves').length;
      return { from, isClosed, to, pictures, isSame: color === paper };
    }, card);
    assert.match(seen.from, /^matrix/);
    // Closed at once, and only a picture of it goes back, from where it was.
    assert.deepEqual(seen, {
      from: seen.from,
      isClosed: true,
      to: seen.from,
      pictures: 0,
      isSame: true,
    });

    // The keys are of the pages from the first moment that there are some.
    const viewer = await page.find('dialog', /^relatorio-ficticio/);
    await page.see('1 de 3', viewer);
    await page.press('End');
    await page.see('3 de 3', viewer);
    await page.press('Escape');
    // The conversation has the mouse and the keyboard again, at once.
    assert.equal(
      await page.run(() => document.querySelector('dialog[open]')),
      null,
    );
    await isAlone(page);

    // A text that waits to be sent, and a table, do the same.
    await chooseDocuments(page, [
      {
        name: 'longo.txt',
        type: 'text/plain',
        bytes: 'Uma linha inventada, que não fala de ninguém.\n'.repeat(11_000),
      },
      { name: 'lista.csv', type: 'text/csv', bytes: 'fruta;caixas\nuva;3\n' },
    ]);
    for (const [name, words] of [
      ['longo.txt', 'Uma linha inventada'],
      ['lista.csv', 'caixas'],
    ] as const) {
      await page.click('button', `Ver ${name}`);
      await page.see(words, await page.find('dialog', name));
      await page.press('PageDown');
      await page.press('Escape');
      await isAlone(page);
    }
  },
);

scenario(
  'what is read grows from its card only once, and a PDF is not drawn until it is almost there',
  async (world) => {
    slowly(world);
    world.accounts[0].fileIs(book(3));
    const page = await world.open();
    await page.resize(1200, 900);
    await goTo(page, chat, 'Só o celular ainda tem este');
    const card = await messageWith(page, 'relatorio-ficticio');
    // The paper is held on its way, so it still is there when the pages come, on any machine.
    const held = await page.run(async (row) => {
      const grown: string[] = [];
      document.addEventListener('animationstart', (event) => {
        if (event.animationName === 'media-grow')
          grown.push((event.target as HTMLElement).className);
      });
      const signs: number[] = [];
      // What turns while the PDF opens, as it comes, and at the moment that the paper is held at.
      new MutationObserver(() => {
        const sign = document.querySelector('.viewer > .loading');
        if (!sign || signs.length) return;
        for (const move of sign.getAnimations()) {
          move.pause();
          move.currentTime = 100;
        }
        signs.push(Number(getComputedStyle(sign).opacity));
      }).observe(document, { childList: true, subtree: true });
      const frames = async (count: number) => {
        for (let frame = 0; frame < count; frame++)
          await new Promise((done) => requestAnimationFrame(done));
      };
      row.querySelector<HTMLElement>('.opens')!.click();
      const blank = document.querySelector<HTMLElement>('.viewer > .blank')!;
      const moves = blank.getAnimations();
      const holdAt = (time: number) => {
        for (const move of moves) {
          move.pause();
          move.currentTime = time;
        }
      };
      const look = () => ({
        opacity: [blank, document.querySelector('.pages')!].map((one) =>
          Number(getComputedStyle(one).opacity),
        ),
        canvases: document.querySelectorAll('.pages canvas').length,
        small: document.querySelectorAll('.leaves canvas').length,
      });
      holdAt(100);
      while (!document.querySelector('.pages .paper-sheet')) await frames(1);
      await frames(30);
      const early = look();
      // Of 360 ms.
      holdAt(300);
      while (!document.querySelector('.pages canvas')) await frames(1);
      await frames(10);
      const late = look();
      for (const move of moves) move.play();
      while (!document.querySelector('.leaves canvas')) await frames(1);
      await frames(2);
      return { early, late, end: look().opacity[1], grown, signs };
    }, card);
    assert.deepEqual(held.early, { opacity: [1, 0], canvases: 0, small: 0 });
    assert.deepEqual(held.signs, [0]);
    assert.deepEqual(held.late.opacity, [1, 0]);
    assert.equal(held.late.small, 0);
    assert.equal(held.end, 1);
    assert.deepEqual(
      held.grown.map((name) => name.split(' ')[0]),
      ['blank'],
    );
    await page.press('Escape');
    await isAlone(page);

    // A text goes on from where its paper was.
    await chooseDocuments(page, [
      { name: 'curto.txt', type: 'text/plain', bytes: 'Uma linha inventada.' },
    ]);
    await page.find('button', 'Ver curto.txt');
    const times = await page.run(async () => {
      const came = new Promise<HTMLElement>((done) => {
        new MutationObserver((_, observer) => {
          const desk = document.querySelector<HTMLElement>('.viewer .desk');
          if (!desk) return;
          observer.disconnect();
          done(desk);
        }).observe(document, { childList: true, subtree: true });
      });
      document
        .querySelector<HTMLElement>('button[aria-label^="Ver curto.txt"]')!
        .click();
      for (const move of document
        .querySelector('.viewer > .blank')!
        .getAnimations()) {
        move.pause();
        move.currentTime = 100;
      }
      return (await came)
        .getAnimations()
        .map(({ currentTime }) => Number(currentTime));
    });
    assert.ok(times.length > 0);
    for (const time of times) assert.ok(time >= 100, `${time}`);
    await page.press('Escape');
    await isAlone(page);
  },
);

scenario(
  'the pages of a PDF glide to another size around their middle, and every key that scrolls counts',
  async (world) => {
    slowly(world);
    world.accounts[0].fileIs(book(12));
    const page = await world.open();
    await page.resize(1200, 900);
    await goTo(page, chat, 'Só o celular ainda tem este');
    await page.click(
      'button',
      /^Abrir relatorio/,
      await messageWith(page, 'relatorio-ficticio'),
    );
    const viewer = await page.find('dialog', /^relatorio-ficticio/);
    await page.see('1 de 12', viewer);
    const isStill = () =>
      until('nothing to move', () =>
        page.run(() => document.getAnimations().length === 0),
      );
    await isStill();

    // Fast, and held: all of the way of each.
    const way = await page.run(async () => {
      const area = document.querySelector('.pages')!;
      const from = area.scrollTop;
      const press = (key: string) =>
        area.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      for (let time = 0; time < 3; time++) press('PageDown');
      for (let time = 0; time < 10; time++) {
        press('ArrowDown');
        await wait(20);
      }
      // While it moves, each frame goes on by 1 px or more.
      for (let last = NaN, same = 0; same < 3;) {
        await new Promise((done) => requestAnimationFrame(done));
        same = area.scrollTop === last ? same + 1 : 0;
        last = area.scrollTop;
      }
      return {
        went: area.scrollTop - from,
        wanted: 3 * 0.9 * area.clientHeight + 400,
      };
    });
    assert.ok(Math.abs(way.went - way.wanted) <= 2, JSON.stringify(way));

    /**
     * What is in the middle of the pages along a change, as a part of its page. The change is stopped
     * and taken to each moment, however slow the machine is.
     */
    const glides = (name: string) =>
      page.run(async (name) => {
        const area = document.querySelector('.pages')!;
        const { left, top, width, height } = area.getBoundingClientRect();
        const middle = { x: left + width / 2, y: top + height / 2 };
        const of = [...area.querySelectorAll('[data-page]')].find((sheet) => {
          const box = sheet.getBoundingClientRect();
          return box.top <= middle.y && box.bottom >= middle.y;
        })!;
        const look = () => {
          const box = of.getBoundingClientRect();
          return { wide: box.width, down: (middle.y - box.top) / box.height };
        };
        const frames = [look()];
        document
          .querySelector<HTMLElement>(`.viewer button[aria-label="${name}"]`)!
          .click();
        const gliding = () => area.getAnimations({ subtree: true });
        for (let frame = 0; !gliding().length && frame < 60; frame++)
          await new Promise((done) => requestAnimationFrame(done));
        const moves = gliding();
        for (const move of moves) move.pause();
        for (const part of [0, 0.1, 0.25, 0.5, 0.75]) {
          for (const move of moves)
            move.currentTime =
              part * Number(move.effect!.getComputedTiming().endTime);
          frames.push(look());
        }
        for (const move of moves) move.finish();
        await new Promise((done) => requestAnimationFrame(done));
        frames.push(look());
        return frames;
      }, name);
    for (const name of ['Aumentar', 'Diminuir']) {
      const frames = await glides(name);
      const [first, last] = [frames[0]!, frames.at(-1)!];
      assert.ok(Math.abs(first.wide - last.wide) > 100);
      // Some on the way, and the same place all along.
      assert.ok(
        frames.some(
          ({ wide }) =>
            Math.abs(wide - first.wide) > 10 && Math.abs(wide - last.wide) > 10,
        ),
        JSON.stringify(frames),
      );
      for (const { down } of frames)
        assert.ok(Math.abs(down - first.down) < 0.01, JSON.stringify(frames));
    }
    // Sharp again once it is still.
    await until('sharp pages', () =>
      page.run(() =>
        [...document.querySelectorAll('.pages canvas')].some((canvas) => {
          const { width } = canvas.getBoundingClientRect();
          return Math.abs((canvas as HTMLCanvasElement).width - width) < 2;
        }),
      ),
    );

    // What is selected stays, also with the column of small pages, which leaves nothing behind.
    await page.press('Control', 'a');
    const selected = () => page.run(() => getSelection()!.toString().length);
    const before = await selected();
    assert.ok(before > 100);
    await page.press('Control', '+');
    await page.click('button', 'Miniaturas', viewer);
    await page.gone('group', 'Miniaturas');
    await page.click('button', 'Miniaturas', viewer);
    await page.find(
      'button',
      'Página 1',
      await page.find('group', 'Miniaturas'),
    );
    await page.click('button', 'Miniaturas', viewer);
    assert.equal(await selected(), before);
    await page.press('Control', 'f');
    await page.press('Escape');
    await page.gone('searchbox', 'Buscar no documento');
    await page.find('dialog', /^relatorio-ficticio/);
    await isStill();
    assert.equal(
      await page.run(() => document.querySelector('.leaving')),
      null,
    );
    await page.click('button', 'Girar', viewer);
    await page.press('Escape');
    await isAlone(page);
  },
);

scenario(
  'with less motion what is read opens and closes, and nothing travels',
  async (world) => {
    slowly(world);
    const settings = join(dirname(world.preferences), 'config/gtk-3.0');
    mkdirSync(settings, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(settings, 'settings.ini'),
      '[Settings]\ngtk-enable-animations=0\n',
    );
    world.accounts[0].fileIs(book(3));
    const page = await world.open();
    assert.ok(
      await page.run(
        () => matchMedia('(prefers-reduced-motion: reduce)').matches,
      ),
    );
    await goTo(page, chat, 'Só o celular ainda tem este');
    await page.run(() => {
      const { dataset } = document.body;
      document.addEventListener('animationstart', ({ animationName }) => {
        if (/grow|land/.test(animationName)) dataset.traveled = animationName;
      });
    });
    await page.click(
      'button',
      /^Abrir relatorio/,
      await messageWith(page, 'relatorio-ficticio'),
    );
    const viewer = await page.find('dialog', /^relatorio-ficticio/);
    await page.see('1 de 3', viewer);
    await until('its page', () =>
      page.run(() => document.querySelector('.pages canvas') !== null),
    );
    // There at once.
    const [from, to] = await page.run(() => {
      const sheet = document.querySelector('.pages [data-page]')!;
      const wide = () => sheet.getBoundingClientRect().width;
      const from = wide();
      document
        .querySelector<HTMLElement>('.viewer button[aria-label="Aumentar"]')!
        .click();
      return [from, wide()];
    });
    assert.ok(Math.abs(to / from - 1.25) < 0.01, `${from} to ${to}`);
    await page.press('Escape');
    await isAlone(page);
    assert.equal(
      await page.run(() => document.body.dataset.traveled ?? null),
      null,
    );
    await openChat(page, 'Clube do Balão');
  },
);

scenario(
  'a video grows from its message and goes back to it with the frame that it had, and leaves nothing',
  async (world) => {
    slowly(world);
    const page = await world.open();
    await page.resize(1200, 900);
    await page.run(() =>
      document.addEventListener(
        'animationstart',
        ({ target, animationName }) => {
          if ((target as HTMLElement).matches('.viewer .frame'))
            document.body.dataset.grew = animationName;
        },
      ),
    );
    const opens = async (name: RegExp, row: Element) => {
      await page.run(() => delete document.body.dataset.grew);
      await page.click('button', name, row);
      await page.find('dialog', 'Vídeo');
      await until('the video to play', () =>
        page.run(() => {
          const video =
            document.querySelector<HTMLVideoElement>('.viewer video');
          return !!video && video.currentTime > 0.2;
        }),
      );
      assert.match(
        (await page.run(() => document.body.dataset.grew)) ?? '',
        /grow/,
      );
      const { colors, size, lands } = await page.run(() => {
        document
          .querySelector('.viewer')!
          .dispatchEvent(new Event('cancel', { cancelable: true }));
        const canvas = document.querySelector<HTMLCanvasElement>(
          '.photo-leaves > canvas',
        )!;
        const { width, height } = canvas;
        const { data } = canvas
          .getContext('2d')!
          .getImageData(0, 0, width, height);
        return {
          colors: new Set(new Uint32Array(data.buffer)).size,
          size: width * height,
          lands: canvas.matches('.lands'),
        };
      });
      assert.ok(colors > 10, `${colors}`);
      assert.ok(size <= 1200 * 900);
      assert.ok(lands);
      await isAlone(page);
    };
    // From the card of a document, and from a video message.
    await opens(
      /^Abrir Passeio de balão\.webm/,
      await goTo(page, chat, 'O passeio de balão, inteiro'),
    );
    await opens(/^Tocar o vídeo/, await messageWith(page, '0:12 · 200 kB'));
  },
);
