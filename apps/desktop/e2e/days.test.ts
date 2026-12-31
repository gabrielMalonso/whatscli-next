import assert from 'node:assert/strict';
import { history, openChat, seesLast } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The days that a person sees, each with its place from the top of the messages. */
const seen = (page: Page) =>
  page.run(() => {
    const area = document.querySelector('.conversation .area')!;
    const { top, height } = area.getBoundingClientRect();
    const shown = (day: Element) => ({
      text: day.textContent,
      // A scroll stops at a whole pixel, and a day can be at part of one.
      at: Math.floor(day.getBoundingClientRect().top - top + 0.01),
    });
    const label = document.querySelector('.day.on-top')!;
    const middle = [...area.querySelectorAll('.day')]
      .filter((day) => getComputedStyle(day).opacity === '1')
      .map(shown)
      .filter(({ at }) => at > -28 && at < height);
    return {
      onTop: label.matches('.shown') ? shown(label) : null,
      middle,
    };
  });

/** Scrolls as a person does until this day of the middle is there, and says what is seen then. */
async function bring(page: Page, day: string, to: number) {
  await page.run(
    (day, to) => {
      const area = document.querySelector('.conversation .area')!;
      const place = [...area.querySelectorAll('.day')]
        .find(({ textContent }) => textContent === day)!
        .getBoundingClientRect().top;
      area.scrollTop += place - area.getBoundingClientRect().top - to;
    },
    day,
    to,
  );
  await page.drawn();
  return seen(page);
}

const goes = (page: Page) =>
  until('the day on top to go', async () => !(await seen(page)).onTop);

scenario(
  'the day of what is read stays on top while the person scrolls, once, and the messages still scroll under it',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    // Just after midnight too, today is taller than the window.
    await account.receive('Capitão', 'Subimos bem devagar. '.repeat(200));
    await account.receive('Capitão', 'O balão chegou');
    await seesLast(page, 'O balão chegou');
    assert.equal((await seen(page)).onTop, null);

    // Two days before today in the document, one after the other.
    const [before, day] = await until('two older days', async () => {
      const days = await page.run(() =>
        [...document.querySelectorAll('.area .day')].map(
          ({ textContent }) => textContent,
        ),
      );
      if (days.length > 2 && days.at(-1) === 'Hoje') return days.slice(-3, -1);
      await page.run(() => {
        document.querySelector('.conversation .area')!.scrollTop = 0;
      });
      await page.drawn();
      return false;
    });
    assert.match(day!, /^Ontem, \d+ de \p{L}+/u);

    // The next one pushes the one on top out, takes its place there, and goes on in it.
    assert.deepEqual(await bring(page, day!, 100), {
      onTop: { text: before, at: 8 },
      middle: [{ text: day, at: 100 }],
    });
    assert.deepEqual(await bring(page, day!, 30), {
      onTop: { text: before, at: -6 },
      middle: [{ text: day, at: 30 }],
    });
    for (const to of [7, -10, -300])
      assert.deepEqual(await bring(page, day!, to), {
        onTop: { text: day, at: 8 },
        middle: [],
      });
    assert.equal((await bring(page, day!, 30)).onTop?.text, before);

    // Today has none, and what it pushes out goes.
    assert.equal((await bring(page, 'Hoje', 30)).onTop?.text, day);
    assert.equal((await bring(page, 'Hoje', -5)).onTop, null);

    // It stays under the mouse, and the wheel there is for the messages.
    await bring(page, day!, -10);
    const place = await page.run(() => {
      const { left, top, width, height } = document
        .querySelector('.day.on-top')!
        .getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    });
    await page.point(place);
    const since = await page.run(() => performance.now());
    await until('longer than it stays', () =>
      page.run((since) => performance.now() - since > 2000, since),
    );
    assert.equal((await seen(page)).onTop?.text, day);
    await page.wheel(await page.find('button', day!), 40);
    assert.deepEqual((await seen(page)).onTop, { text: day, at: 8 });
    await bring(page, day!, -10);
    await page.hover(await page.find('button', 'Mais recentes'));
    await goes(page);
    assert.deepEqual((await seen(page)).middle, [{ text: day, at: -10 }]);

    // Neither a message nor another size of the window is the person who scrolls.
    await account.receive('Capitão', 'E desceu no campo');
    await page.find('button', 'Novas mensagens');
    assert.equal((await seen(page)).onTop, null);
    for (const width of [560, 1000]) {
      await page.resize(width, 700);
      assert.equal((await seen(page)).onTop, null);
    }
    await page.wheel(await history(page), 60);
    assert.equal((await seen(page)).onTop?.text, day);
  },
);
