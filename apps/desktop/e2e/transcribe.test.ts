import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fits, openChat } from './support/conversation.ts';
import { Groq } from './support/groq.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const chat = 'Mostruário de Mensagens';
const long =
  'Oi! Aqui é a Baronesa Beterraba. Passei na loja ontem à tarde para ver as estrelas de papel, mas vocês já tinham fechado. Queria saber se dá para separar três caixas para mim, duas azuis e uma amarela. Se a amarela tiver acabado, pode ser verde mesmo. Consigo buscar na sexta, depois das seis. Se for mais fácil entregar, me avisa quanto fica, por favor. Obrigada!';

const topOf = (page: Page, element: Element): Promise<number> =>
  page.run(
    (element) => (element as HTMLElement).getBoundingClientRect().top,
    element as unknown,
  );

/** What was clicked did not move under the pointer. */
async function keeps(
  page: Page,
  element: Element,
  act: () => Promise<unknown>,
): Promise<void> {
  const before = await topOf(page, element);
  await act();
  await page.drawn();
  const now = await topOf(page, element);
  assert.ok(Math.abs(now - before) <= 1.5, `from ${before} to ${now}`);
}

/** Puts the element at this distance from the top of the messages. */
const scrollTo = async (page: Page, element: Element, top: number) => {
  await page.run(
    (element, top) => {
      const area = document.querySelector(
        '[role=region][aria-label="Mensagens"]',
      )!;
      area.scrollTop +=
        (element as HTMLElement).getBoundingClientRect().top -
        area.getBoundingClientRect().top -
        top;
    },
    element as unknown,
    top,
  );
  await page.drawn();
};

scenario(
  'without a key, "Transcrever" leads to its settings and back, and only then a click asks Groq',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const button = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, button, 200);
    const place = await topOf(page, button);
    await page.clickOn(button);
    await groq.answer(1, { code: 'GROQ_KEY_MISSING', message: 'Falta.' });
    await page.find('region', 'Transcrição');
    // It has the keyboard already.
    await page.type('gsk_fictional');
    await page.press('Enter');
    await page.gone('dialog', 'Configurações');
    assert.equal(readFileSync(world.groqKey, 'utf8'), 'gsk_fictional');
    await until('the button to have the keyboard', () =>
      page.run(
        (button) => document.activeElement === button,
        button as unknown,
      ),
    );
    assert.ok(Math.abs((await topOf(page, button)) - place) <= 1.5);
    // Keeping a key sends nothing by itself.
    assert.equal(await groq.asked(), 1);

    await page.click('button', 'Configurações');
    await page.click('button', 'Transcrição');
    await page.see('Chave guardada');
    await page.click('button', 'Trocar a chave');
    await page.click('button', 'Criar uma chave na Groq');
    await until('the browser', () => world.opened.length > 0);
    assert.deepEqual(world.opened, ['https://console.groq.com/keys']);
    await page.click('button', 'Cancelar');
    await page.click('button', 'Apagar a chave');
    await page.find('button', 'Criar uma chave na Groq');
    assert.equal(world.hasGroqKey, false);
    await page.resize(480, 640);
    await fits(page);
  },
);

scenario(
  'the words of an audio open, close and grow without moving what was clicked',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const button = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, button, 200);

    await keeps(page, button, async () => {
      await page.clickOn(button);
      await until('what says that they are coming', () =>
        page.run(() => document.querySelector('.coming') !== null),
      );
      await groq.answer(1, { code: 'GROQ_LATE', message: 'A Groq demorou.' });
      await page.see('A Groq demorou.');
      await page.click('button', 'Tentar de novo');
      await groq.answer(2, { text: long, parts: [] });
      await page.find('button', 'Ver tudo');
    });
    const words = await page.run(
      () => document.querySelector('.words-in') as unknown as Element,
    );
    await keeps(page, words, () => page.click('button', 'Ver tudo'));
    const less = await page.find('button', 'Ver menos');
    // The words took it below the text box.
    await scrollTo(page, less, 200);
    await keeps(page, less, () => page.clickOn(less));
    await page.find('button', 'Ver tudo');
    await scrollTo(page, button, 200);
    await keeps(page, button, () => page.clickOn(button));
    assert.deepEqual(await page.all('button', 'Copiar o texto'), []);
    await keeps(page, button, () => page.clickOn(button));
    await page.find('button', 'Copiar o texto');
    assert.equal(await groq.asked(), 2);

    await page.resize(480, 640);
    await fits(page);
  },
);

scenario(
  'while an audio plays its words open and close, and nothing in its line moves',
  async (world) => {
    const page = await world.open();
    await page.resize(480, 640);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const words = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, words, 200);
    const places = () =>
      page.run(() =>
        [
          ...document
            .querySelector('.audio')!
            .querySelectorAll('.play, .track, .to-words'),
        ].map((part) => {
          const { left, width } = part.getBoundingClientRect();
          return [left, width];
        }),
      );
    const before = await places();

    // A click on the wave plays from there.
    await page.clickOn(
      await page.run(
        () => document.querySelector('.track') as unknown as Element,
      ),
    );
    await page.click('button', 'Velocidade 1×');
    await page.find('button', 'Velocidade 1.5×');
    await until('the middle', async () =>
      page.run(
        () =>
          document.querySelector<HTMLInputElement>('.track input')!
            .valueAsNumber > 3,
      ),
    );
    assert.deepEqual(await places(), before);
    await page.clickOn(words);
    await groq.answer(1, { text: 'Oi, Baronesa!', parts: [] });
    await page.find('button', 'Copiar o texto');
    await page.clickOn(words);
    await page.gone('button', 'Copiar o texto');
    assert.deepEqual(await places(), before);

    // It draws itself only while it plays and can be seen.
    await page.run(() => {
      const { requestAnimationFrame: real } = window;
      document.body.dataset.frames = '0';
      window.requestAnimationFrame = (next) => {
        const { dataset } = document.body;
        dataset.frames = String(Number(dataset.frames) + 1);
        return real(next);
      };
    });
    const frames = async () => {
      const count = () => page.run(() => Number(document.body.dataset.frames));
      const start = await count();
      await page.run(() => new Promise((done) => setTimeout(done, 300)));
      return (await count()) - start;
    };
    assert.ok((await frames()) > 3);
    await scrollTo(page, words, -2000);
    await until('it to rest out of sight', async () => (await frames()) === 0);
    await scrollTo(page, words, 200);
    await until('it to move again', async () => (await frames()) > 3);

    await page.click('button', 'Pausar');
    assert.deepEqual(await page.all('button', /^Velocidade/), []);
    assert.deepEqual(await places(), before);
    // The mouse is on the button now.
    await until('it to rest', async () => (await frames()) === 0);
    await fits(page);
    assert.equal(await groq.asked(), 1);
  },
);

scenario(
  'at the end of a conversation the words of its audio open up, and the end stays on screen all along',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, 'Fada Panqueca');
    const button = (await page.all('button', 'Transcrever')).at(-1)!;
    // The pace of a Mac, which goes a little too far.
    await page.run(() => (document.documentElement.dataset.pace = 'natural'));
    /** Where the lower edge of the last bubble is in each frame, and how high it is. */
    const watch = () =>
      page.run(() => {
        const seen: [bottom: number, height: number][] = [];
        Object.assign(window, { seen });
        const look = () => {
          const last = [...document.querySelectorAll('.bubble')].at(-1)!;
          // It measures what is drawn: after the scroll went to its place in the same frame.
          const drawn = new IntersectionObserver(([entry]) => {
            drawn.disconnect();
            const end = document.querySelector('.to-end') ? 999 : 0;
            const { bottom, height } = entry!.boundingClientRect;
            seen.push([bottom + end, height]);
            if (seen.length < 60) requestAnimationFrame(look);
          });
          drawn.observe(last);
        };
        look();
      });
    const seen = async () => {
      const all = await until('the last frame', async () => {
        const all = await page.run(
          () => (window as unknown as { seen: [number, number][] }).seen,
        );
        return all.length === 60 && all;
      });
      return {
        bottoms: all.map(([bottom]) => bottom),
        heights: all.map(([, height]) => height),
      };
    };
    /** It goes there in steps, and not at once. */
    const grows = (heights: number[]) => {
      const [low, high] = [heights[0]!, heights.at(-1)!].toSorted(
        (one, other) => one - other,
      );
      const between = heights.filter(
        (height) => height > low! + 2 && height < high! - 2,
      );
      assert.ok(new Set(between).size >= 2, heights.join(' '));
    };
    await page.clickOn(button);
    await watch();
    await groq.answer(1, { text: long, parts: [] });
    await page.find('button', 'Copiar o texto');
    const opening = await seen();
    const start = opening.bottoms[0]!;
    assert.ok(
      opening.bottoms.every((bottom) => Math.abs(bottom - start) <= 6),
      opening.bottoms.join(' '),
    );
    grows(opening.heights);
    await watch();
    await page.clickOn(button);
    await page.gone('button', 'Copiar o texto');
    const closing = await seen();
    // It ends where it began, never past the end.
    assert.ok(
      closing.bottoms.every((bottom) => Math.abs(bottom - start) <= 6),
      closing.bottoms.join(' '),
    );
    grows(closing.heights);

    // Opened, and closed again before that ends.
    await watch();
    await page.run((button) => {
      (button as HTMLElement).click();
      const look = () =>
        document.querySelector('[data-unfolds]')
          ? setTimeout(() => (button as HTMLElement).click(), 60)
          : requestAnimationFrame(look);
      look();
    }, button as unknown);
    const both = await seen();
    assert.ok(Math.abs(both.heights.at(-1)! - closing.heights.at(-1)!) <= 1);
    assert.ok(
      Math.max(...both.heights) > closing.heights.at(-1)! + 2,
      both.heights.join(' '),
    );
    assert.deepEqual(await page.all('button', 'Copiar o texto'), []);
    assert.equal(
      await page.run(() => document.querySelector('[data-unfolds]')),
      null,
    );
  },
);

scenario(
  'a scroll while the words of an audio open or close is not lost',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, 'Fada Panqueca');
    // Time enough to scroll in the middle of it.
    await page.run(() => (document.documentElement.dataset.pace = 'loose'));
    const button = (await page.all('button', 'Transcrever')).at(-1)!;
    /** Scrolls in a frame of the movement, or in the one where it begins, before it is drawn. */
    const scrollAs = (frame: number, by = -160) =>
      page.run(
        (frame, by) => {
          delete document.body.dataset.left;
          const area = document.querySelector<HTMLElement>('.area')!;
          const row = [...area.querySelectorAll<HTMLElement>('.entry')].at(-1)!;
          let seen = 0;
          const before = row.offsetHeight;
          const look = () => {
            // The new height is here before the scroller hears of it.
            if (row.offsetHeight === before || seen++ < frame)
              return void requestAnimationFrame(look);
            area.scrollTop += by;
            document.body.dataset.left = String(area.scrollTop);
          };
          look();
        },
        frame,
        by,
      );
    const stays = async () => {
      const left = await until('the scroll', () =>
        page.run(() => document.body.dataset.left),
      );
      await until('everything in its place', () =>
        page.run(() => !document.querySelector('.entry[style*="height"]')),
      );
      await page.drawn();
      const now = await page.run(
        () => document.querySelector('.area')!.scrollTop,
      );
      assert.ok(Math.abs(now - Number(left)) <= 1.5, `${left} to ${now}`);
      await page.click('button', 'Mais recentes');
      await page.gone('button', 'Mais recentes');
    };
    await scrollAs(3);
    await page.clickOn(button);
    await groq.answer(1, { text: long, parts: [] });
    await stays();
    for (const frame of [3, 0, 0]) {
      await scrollAs(frame);
      await page.clickOn(button);
      await stays();
    }

    // Who is a little short of the end, and goes to it in that frame, did not leave it.
    await page.run(() => {
      document.querySelector('.area')!.scrollTop -= 5;
    });
    await page.drawn();
    await scrollAs(0, 4);
    await page.clickOn(button);
    await page.find('button', 'Copiar o texto');
    await until('the end', () =>
      page.run(() => {
        const area = document.querySelector('.area')!;
        const { scrollHeight, scrollTop, clientHeight } = area;
        const moves = document.querySelector('.entry[style*="height"]');
        return !moves && scrollHeight - scrollTop - clientHeight <= 1;
      }),
    );
    assert.deepEqual(await page.all('button', 'Mais recentes'), []);
  },
);

scenario(
  'what is clicked while the words of another audio open stays under the pointer',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    await page.run(() => (document.documentElement.dataset.pace = 'loose'));
    const [first, second] = await page.all('button', 'Transcrever');
    await scrollTo(page, first!, 200);
    await page.clickOn(first!);
    await groq.answer(1, { text: long, parts: [] });
    await page.find('button', 'Copiar o texto');
    await page.clickOn(first!);
    await page.gone('button', 'Copiar o texto');
    await page.drawn();
    const place = await page.run(
      (first, second) =>
        new Promise<number>((done) => {
          (first as HTMLElement).click();
          const look = () => {
            if (!document.querySelector('[data-unfolds]'))
              return void requestAnimationFrame(look);
            setTimeout(() => {
              const top = (second as HTMLElement).getBoundingClientRect().top;
              (second as HTMLElement).click();
              done(top);
            }, 80);
          };
          look();
        }),
      first as unknown,
      second as unknown,
    );
    await page.drawn();
    assert.ok(Math.abs((await topOf(page, second!)) - place) <= 1.5);
    await groq.answer(2, { text: 'Oi, Baronesa!', parts: [] });
    await until(
      'both',
      async () => (await page.all('button', 'Copiar o texto')).length === 2,
    );
    await page.drawn();
    assert.ok(Math.abs((await topOf(page, second!)) - place) <= 1.5);
  },
);
