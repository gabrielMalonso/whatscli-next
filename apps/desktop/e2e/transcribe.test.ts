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
      await until('the shape of the words', () =>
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
  'the part being said lights up, and a click on one plays from there',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 740);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const button = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, button, 200);
    await page.clickOn(button);
    const parts = [
      'Oi, Baronesa!',
      'As estrelas chegaram.',
      'Pode buscar.',
    ].map((text, index) => ({ text, start: index * 2.5 }));
    await groq.answer(1, {
      text: parts.map(({ text }) => text).join(' '),
      parts,
    });
    const part = (index: number) =>
      until('the parts', () =>
        page.run(
          (index) =>
            (document.querySelectorAll('.part')[index] ??
              null) as unknown as Element | null,
          index,
        ),
      );
    const now = () =>
      page.run(() => document.querySelector('.part.now')?.textContent ?? null);
    const says = (index: number) =>
      until(`part ${index}`, async () => (await now()) === parts[index]!.text);
    await part(2);
    assert.equal(await now(), null);
    await page.clickOn(await part(1));
    await page.find('button', 'Pausar');
    await says(1);
    // It goes on by itself.
    await says(2);
    await page.clickOn(await part(0));
    await says(0);
    assert.equal(await groq.asked(), 1);
  },
);

scenario(
  'while an audio plays the speed takes the place of its words, which still close, and nothing moves',
  async (world) => {
    const page = await world.open();
    await page.resize(480, 640);
    const groq = await Groq.pretend(page);
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const words = (await page.all('button', 'Transcrever'))[0]!;
    await scrollTo(page, words, 200);
    /** From the top left corner of the bubble: what stays while it plays. */
    const places = () =>
      page.run(() => {
        const audio = document.querySelector('.audio')!;
        const bubble = audio.closest('.bubble')!;
        const from = bubble.getBoundingClientRect();
        return ['.track', '.play', '.play + button', '.length', 'time']
          .map((name) => bubble.querySelector(name)!.getBoundingClientRect())
          .concat(from)
          .map(({ left, top, height }) => [
            left - from.left,
            top - from.top,
            height,
          ]);
      });
    /** What is a whole pixel or more from its place: less is only how it is drawn. */
    const moved = async (from: number[][]) =>
      (await places())
        .slice(0, from.length)
        .filter((place, index) =>
          place.some((value, at) => Math.abs(value - from[index]![at]!) >= 1),
        );
    const before = await places();
    await page.clickOn(words);
    await groq.answer(1, { text: 'Oi, Baronesa!', parts: [] });
    await page.find('button', 'Copiar o texto');
    // Under the line of the button, so only the bubble got higher.
    assert.deepEqual(await moved(before.slice(0, -1)), []);

    // A click on the wave plays from there.
    const open = await places();
    await page.clickOn(
      await page.run(
        () => document.querySelector('.track') as unknown as Element,
      ),
    );
    await page.find('button', 'Velocidade 1×');
    await until('the middle', async () =>
      page.run(
        () =>
          document.querySelector<HTMLInputElement>('.track input')!
            .valueAsNumber > 3,
      ),
    );
    assert.deepEqual(await moved(open), []);
    await page.click('button', 'Transcrição automática, pode ter erros');
    assert.deepEqual(await page.all('button', 'Copiar o texto'), []);
    assert.deepEqual(await moved(before), []);

    await page.click('button', 'Pausar');
    await page.find('button', 'Transcrição automática, pode ter erros');
    assert.deepEqual(await page.all('button', /^Velocidade/), []);
    assert.deepEqual(await moved(before), []);
    await fits(page);

    // Pressed as the audio ends, the speed becomes "Transcrever": that sends nothing.
    await page.run(() => {
      const [, short] = document.querySelectorAll('.audio');
      const look = () => {
        const button = short!.querySelector<HTMLElement>('.to-words');
        if (!button) return void requestAnimationFrame(look);
        button.click();
        document.body.dataset.clicked = '';
      };
      const wait = () =>
        short!.querySelector('.rate') ? look() : requestAnimationFrame(wait);
      wait();
    });
    await page.clickOn((await page.all('button', 'Tocar'))[1]!);
    await until('the click', () =>
      page.run(() => document.body.dataset.clicked !== undefined),
    );
    await page.drawn();
    assert.equal(await groq.asked(), 1);
  },
);
