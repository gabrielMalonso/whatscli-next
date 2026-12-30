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
  page.run((element) => element.getBoundingClientRect().top, element);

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
        element.getBoundingClientRect().top -
        area.getBoundingClientRect().top -
        top;
    },
    element,
    top,
  );
  await page.drawn();
};

/**
 * What moves among the messages waits for the test, which takes it from part to part: a slow
 * machine draws few frames, or none, of what takes a moment.
 */
const holdMoves = (page: Page) =>
  page.run(() => {
    const held: Animation[] = [];
    const { animate } = Element.prototype;
    Object.assign(window, { held, animate });
    Element.prototype.animate = function (...how) {
      const move = animate.apply(this, how);
      if (this.closest('.area')) {
        move.pause();
        held.push(move);
      }
      return move;
    };
  });
type Held = { held: Animation[]; animate: typeof Element.prototype.animate };

scenario(
  'without a key, "Transcrever" leads to its settings and back, and only then a click asks Groq',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await page.run(() => {
      Object.assign(window, { asked: 0 });
      MediaDevices.prototype.getUserMedia = () => {
        (window as unknown as { asked: number }).asked++;
        return Promise.reject(new DOMException('', 'NotFoundError'));
      };
    });
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const button = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, button, 200);
    const place = await topOf(page, button);
    await page.clickOn(button);
    await groq.answer(1, { code: 'GROQ_KEY_MISSING', message: 'Falta.' });
    await page.find('region', 'Áudio');
    // Nobody asked for the microphone, whose level is in the same section.
    await page.find('button', 'Testar');
    assert.equal(
      await page.run(() => (window as unknown as { asked: number }).asked),
      0,
    );
    // It has the keyboard already.
    await page.type('gsk_fictional');
    await page.press('Enter');
    await page.gone('dialog', 'Configurações');
    assert.equal(readFileSync(world.groqKey, 'utf8'), 'gsk_fictional');
    await until('the button to have the keyboard', () =>
      page.run((button) => document.activeElement === button, button),
    );
    assert.ok(Math.abs((await topOf(page, button)) - place) <= 1.5);
    // Keeping a key sends nothing by itself.
    assert.equal(await groq.asked(), 1);

    await page.click('button', 'Configurações');
    await page.click('button', 'Áudio');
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
    const words = await page.run(() => document.querySelector('.words-in')!);
    // They come from a little below, and would be measured on their way.
    await until('the words to rest', () =>
      page.run(() => document.querySelector('[data-unfolds]') === null),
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
    // It starts again at its end, so what is slow here finds it still playing.
    await page.run(() => {
      const { play } = HTMLMediaElement.prototype;
      HTMLMediaElement.prototype.play = function () {
        this.loop = true;
        const from = () => Object.assign(window, { from: this.currentTime });
        this.addEventListener('seeking', from, { once: true });
        Object.assign(window, { sound: this });
        return play.call(this);
      };
    });
    /** Where the audio is, or null when it does not play. */
    const time = () =>
      page.run(() => {
        const { sound } = window as unknown as { sound: HTMLAudioElement };
        return sound.paused ? null : sound.currentTime;
      });

    // A click on the wave plays from there.
    await page.clickOn(await page.run(() => document.querySelector('.track')!));
    await page.click('button', 'Velocidade 1×');
    await page.find('button', 'Velocidade 1.5×');
    const from = await until('the middle', () =>
      page.run(() => (window as unknown as { from?: number }).from),
    );
    assert.ok(from > 3 && from < 5, `from ${from} of 8`);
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
      Object.assign(window, { real, asked: 0 });
      window.requestAnimationFrame = (next) => {
        (window as unknown as { asked: number }).asked++;
        return real(next);
      };
    });
    /** The drawing in the message. Out of sight, the one of its line moves instead. */
    const shape = () =>
      page.run(() =>
        document.querySelector('.history .ribbon path')!.getAttribute('d'),
      );
    /** In how many of ten frames, which take as long as they take, something asks for the next. */
    const frames = () =>
      page.run(
        () =>
          new Promise<number>((done) => {
            const now = window as unknown as {
              real: typeof requestAnimationFrame;
              asked: number;
            };
            let [seen, moved, before] = [0, 0, now.asked];
            const look = () => {
              if (now.asked !== before) moved++;
              before = now.asked;
              if (++seen > 10) done(moved);
              else now.real.call(window, look);
            };
            now.real.call(window, look);
          }),
      );
    await until('it to move', async () => (await frames()) >= 9);
    await scrollTo(page, words, -2000);
    await page.find('group', 'Tocando');
    await until('it to rest out of sight', async () => {
      const drawn = await shape();
      await frames();
      return (await shape()) === drawn;
    });
    const drawn = await shape();
    const then = await time();
    assert.notEqual(then, null, 'it still plays');
    await until('it to play on', async () => (await time()) !== then);
    assert.equal(await shape(), drawn);
    assert.notEqual(await time(), null, 'it still plays');
    await scrollTo(page, words, 200);
    await page.gone('group', 'Tocando');
    await until('it to move again', async () => (await frames()) >= 9);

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
    /** The last bubble at each of these parts of the movement that is held. */
    const seenAt = async (parts: number[]) => {
      // The picture of the words that go moves first, alone.
      await until('the bubble to move', () =>
        page.run(() =>
          (window as unknown as Held).held.some(({ effect }) =>
            (effect as KeyframeEffect).target!.matches('.bubble'),
          ),
        ),
      );
      return page.run((parts) => {
        const { held } = window as unknown as Held;
        const last = [...document.querySelectorAll('.bubble')].at(-1)!;
        return parts.map((part) => {
          for (const move of held)
            move.currentTime =
              part * Number(move.effect!.getComputedTiming().endTime);
          const { bottom, height } = last.getBoundingClientRect();
          return { bottom, height };
        });
      }, parts);
    };
    /** The movement ends, and the next one is held too. */
    const letGo = async () => {
      await page.run(() => {
        const { held } = window as unknown as Held;
        for (const move of held.splice(0))
          if (move.playState !== 'idle') move.finish();
      });
      await until('everything in its place', () =>
        page.run(() => !document.querySelector('.entry[style*="height"]')),
      );
    };
    const last = () =>
      page.run(() => {
        const last = [...document.querySelectorAll('.bubble')].at(-1)!;
        const { bottom, height } = last.getBoundingClientRect();
        return { bottom, height };
      });
    const near = (one: number, other: number) =>
      assert.ok(Math.abs(one - other) <= 1.5, `${one} is not ${other}`);
    const closed = await last();
    await holdMoves(page);

    await page.clickOn(button);
    await groq.answer(1, { text: long, parts: [] });
    const opening = await seenAt([0, 0.2, 0.5, 0.999]);
    // All by the clock of the page: another one can draw these apart from it.
    const moved = await page.run(() =>
      (window as unknown as Held).held.flatMap((move) =>
        (move.effect as KeyframeEffect).getKeyframes().flatMap(Object.keys),
      ),
    );
    assert.ok(moved.includes('height') && moved.includes('top'), `${moved}`);
    assert.ok(!moved.some((name) => /transform|translate/.test(name)));
    await letGo();
    const open = await last();
    // From the height that it had to the new one, a little past it, and all along at the end.
    near(opening[0]!.height, closed.height);
    assert.ok(opening[1]!.height > closed.height + 20);
    assert.ok(opening[1]!.height < open.height - 20);
    assert.ok(opening[2]!.height > open.height);
    near(opening[3]!.height, open.height);
    for (const { bottom } of [...opening, open]) near(bottom, closed.bottom);

    await page.clickOn(button);
    const closing = await seenAt([0, 0.1, 0.999]);
    await letGo();
    near(closing[0]!.height, open.height);
    assert.ok(closing[1]!.height < open.height - 20);
    assert.ok(closing[1]!.height > closed.height + 20);
    near(closing[2]!.height, closed.height);
    for (const { bottom } of closing) near(bottom, closed.bottom);
    assert.deepEqual(await last(), closed);

    // Closed again half way, it goes back from there.
    await page.clickOn(button);
    const [, half] = await seenAt([0, 0.2]);
    await page.run(() => {
      (window as unknown as Held).held.length = 0;
    });
    await page.clickOn(button);
    const [back] = await seenAt([0]);
    near(back!.height, half!.height);
    near(back!.bottom, closed.bottom);
    await letGo();
    assert.deepEqual(await last(), closed);
    assert.deepEqual(await page.all('button', 'Copiar o texto'), []);

    // And as it is drawn, whatever the frames: never away from the end, and no button to it.
    await page.run(() => {
      Element.prototype.animate = (
        window as unknown as { animate: typeof Element.prototype.animate }
      ).animate;
    });
    const watch = () =>
      page.run(() => {
        const seen: number[] = [];
        const watching = { seen, on: true, late: 0 };
        Object.assign(window, { watching });
        const last = [...document.querySelectorAll('.bubble')].at(-1)!;
        const look = () => {
          // It measures what is drawn: after the scroll went to its place in the same frame.
          const drawn = new IntersectionObserver(([entry]) => {
            drawn.disconnect();
            const end = document.querySelector('.to-end') ? 999 : 0;
            seen.push(entry!.boundingClientRect.bottom + end);
            if (watching.on) requestAnimationFrame(look);
          });
          drawn.observe(last);
          // Nothing goes ahead of the rest either while the page is late, for the first frames.
          if (watching.late > 4 || !last.closest('[style*="height"]')) return;
          watching.late++;
          setTimeout(() => {
            const start = performance.now();
            while (performance.now() - start < 15);
            seen.push(last.getBoundingClientRect().bottom);
          });
        };
        look();
      });
    const stays = async () => {
      await page.drawn();
      await until('everything in its place', () =>
        page.run(() => !document.querySelector('.entry[style*="height"]')),
      );
      await page.drawn();
      const { seen, late } = await page.run(() => {
        const { watching } = window as unknown as {
          watching: { seen: number[]; on: boolean; late: number };
        };
        watching.on = false;
        return watching;
      });
      assert.ok(late > 0, 'it moved');
      for (const bottom of seen) near(bottom, closed.bottom);
    };
    for (let times = 0; times < 2; times++) {
      await watch();
      await page.clickOn(button);
      await stays();
    }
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
    await page.run(() => (document.documentElement.dataset.pace = 'loose'));
    const button = (await page.all('button', 'Transcrever')).at(-1)!;
    /** Scrolls in the middle of the movement, or in the frame where it begins, before it is drawn. */
    const scrollAs = async (when: 'middle' | 'start', by = -160) => {
      const frame = when === 'middle' ? 3 : 0;
      if (frame) await holdMoves(page);
      await page.run(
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
            if (frame) {
              const { held, animate } = window as unknown as Held;
              Element.prototype.animate = animate;
              if (!held.length)
                return void (document.body.dataset.left = 'nothing moves');
              for (const move of held) {
                move.currentTime = 100;
                move.play();
              }
            }
            area.scrollTop += by;
            document.body.dataset.left = String(area.scrollTop);
          };
          look();
        },
        frame,
        by,
      );
    };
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
    await scrollAs('middle');
    await page.clickOn(button);
    await groq.answer(1, { text: long, parts: [] });
    await stays();
    for (const when of ['middle', 'start', 'start'] as const) {
      await scrollAs(when);
      await page.clickOn(button);
      await stays();
    }

    // Who is a little short of the end, and goes to it in that frame, did not leave it.
    await page.run(() => {
      document.querySelector('.area')!.scrollTop -= 5;
    });
    await page.drawn();
    await scrollAs('start', 4);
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
    await holdMoves(page);
    const place = await page.run(
      (first, second) =>
        new Promise<number>((done) => {
          first.click();
          const look = () => {
            const { held, animate } = window as unknown as Held;
            if (!held.length) return void requestAnimationFrame(look);
            Element.prototype.animate = animate;
            for (const move of held) {
              move.currentTime = 80;
              move.play();
            }
            const top = second.getBoundingClientRect().top;
            second.click();
            done(top);
          };
          look();
        }),
      first!,
      second!,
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
