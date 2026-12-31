import assert from 'node:assert/strict';
import {
  history,
  openChat,
  position,
  scrollUp,
  seesLast,
  staysAt,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const calendar = 'Ir para uma data';

/**
 * Scrolls up until a date is on top, which today has none, and all of it is in sight: the next one
 * pushes it out under the header, where a click opens the details of the chat. Says where it is.
 */
async function dateOnTop(page: Page): Promise<{ x: number; y: number }> {
  const area = await history(page);
  return until('the whole date on top', async () => {
    const place = await page.run((area) => {
      const date = document.querySelector('.day.on-top.shown');
      if (!date) return null;
      const { x, y, width, height } = date.getBoundingClientRect();
      const whole = y >= area.getBoundingClientRect().top;
      return { x: x + width / 2, y: y + height / 2, whole };
    }, area);
    if (place?.whole) return place;
    // Late in the day, today is many screens long.
    await page.wheel(area, place ? -100 : -2000);
    return null;
  });
}

async function openCalendar(page: Page): Promise<void> {
  // The mouse rests on it first, as that of a person does, and then it does not leave.
  const { x, y } = await until('the mouse on the date', async () => {
    const place = await dateOnTop(page);
    await page.point(place);
    const rests = await page.run(
      () => !!document.querySelector('.day.on-top.shown:hover'),
    );
    return rests && place;
  });
  await page.clickAt(x, y);
  await page.find('dialog', calendar);
}

/** What the calendar shows: its month, and the names of the days that can be chosen. */
const shown = (page: Page) =>
  page.run(() => {
    const box = document.querySelector('.menu.calendar')!;
    return {
      month: box.querySelector('b')!.textContent,
      days: [...box.querySelectorAll('.days button')]
        .filter((day) => day.ariaDisabled === 'false')
        .map((day) => day.ariaLabel!),
      focused: document.activeElement?.ariaLabel ?? null,
    };
  });

/** Goes back so many months, and waits for the days of the last one. */
async function monthsBack(page: Page, count: number) {
  for (let month = 0; month < count; month++) await page.press('PageUp');
  return until('days with messages', async () => {
    const now = await shown(page);
    return now.days.length > 0 && now;
  });
}

/** The date that is where a chosen day goes to, once nothing moves. */
const landed = (page: Page, day: string) =>
  until(`${day} at the top`, () =>
    page.run((day) => {
      const area = document.querySelector('.conversation .area')!;
      if (area.getAnimations().length) return false;
      const { top } = area.getBoundingClientRect();
      return [...area.querySelectorAll('.day')].some((date) => {
        const at = date.getBoundingClientRect().top - top;
        // "terça-feira, 3 de junho de 2025" and "Terça, 3 de junho de 2025".
        const [, rest] = day.split(', ');
        return (
          // It is there at 7, and up to 3 lower once the messages before it came.
          at > 5 &&
          at < 11 &&
          rest!.startsWith(date.textContent.split(', ')[1]!)
        );
      });
    }, day),
  );

const pages = (commands: readonly { command: string }[]) =>
  commands.filter(({ command }) => command.startsWith('messages'));

scenario(
  'a date takes the person to a day of long ago at once, and the messages go on from there',
  async (world) => {
    const [account] = world.accounts;
    await account.order('years Clube 5000');
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    await account.receive('Clube', 'Quem traz as cordas?');
    await seesLast(page, 'Quem traz as cordas?');
    const read = () => account.seen.length;

    // A click elsewhere closes it, and so does Esc, which gives the keyboard back.
    await openCalendar(page);
    await page.clickOn(await page.find('button', 'Buscar na conversa'));
    await page.gone('dialog', calendar);
    await page.press('Escape');
    await openCalendar(page);
    await page.press('ArrowLeft');
    assert.match((await shown(page)).focused!, /\d{4}/);
    await page.press('Escape');
    await page.gone('dialog', calendar);

    await openCalendar(page);
    const asked = pages(account.commands).length;
    const { days } = await monthsBack(page, 12);
    const day = days[3]!;
    await page.click('button', day);
    await page.gone('dialog', calendar);
    await landed(page, day);
    const [first, ...others] = pages(account.commands).slice(asked);
    assert.equal(first!.command, 'messages-since');
    // Only the pages around it.
    assert.ok(others.length <= 2, `${others.length} pages`);

    // Up and down from there, over more than a page. More rows come when less than a screen is
    // left, so each step is less than that.
    const by = 400;
    for (let step = 0; step < 15; step++) await scrollUp(page, by);
    const area = await history(page);
    for (let step = 0; step < 33; step++) {
      // The next page can still be on its way, as in `scrollUp`.
      await until('room to scroll down', () =>
        page.run(
          ({ scrollHeight, scrollTop, clientHeight }, by) =>
            clientHeight > by && scrollHeight - scrollTop - clientHeight > by,
          area,
          by,
        ),
      );
      await page.drawn();
      const before = (await position(page))!;
      await page.wheel(area, by);
      await staysAt(page, { ...before, bottom: before.bottom - by });
    }

    // What comes meanwhile moves nothing, and is not read.
    const seen = read();
    const place = (await position(page))!;
    await account.receive('Clube', 'Eu levo as cordas');
    await page.find('button', 'Novas mensagens');
    await staysAt(page, place);
    assert.equal(read(), seen);
    await page.click('button', 'Novas mensagens');
    await seesLast(page, 'Eu levo as cordas');
    await until('it to be read', () => read() > seen);
  },
);

scenario(
  'the first click on a date opens the calendar at once',
  async (world) => {
    const [account] = world.accounts;
    await account.order('years Clube 5000');
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    // By the frames of the page, which a slow computer has fewer of.
    await page.run(() => {
      const count = { frames: 0 };
      Object.assign(window, { count });
      const next = () => {
        if (document.querySelector('.menu.calendar')) return;
        count.frames++;
        requestAnimationFrame(next);
      };
      addEventListener('click', next, { capture: true, once: true });
    });
    await openCalendar(page);
    const { frames } = await page.run(
      () => (window as unknown as { count: { frames: number } }).count,
    );
    assert.ok(frames <= 10, `it took ${frames} frames`);
  },
);

scenario(
  'the keyboard goes to a date, chooses a day, and comes back to the present',
  async (world) => {
    const [account] = world.accounts;
    await account.order('years Clube 5000');
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    // The date is just before the messages.
    await page.run(() =>
      document.querySelector<HTMLElement>('.conversation .area')!.focus(),
    );
    const release = await page.hold('Shift');
    await page.press('Tab');
    await release();
    await page.press('Enter');
    await page.find('dialog', calendar);
    await monthsBack(page, 3);
    // The arrows stop at every day, so the names say which ones have something. From the end of a
    // month they go on to the next one.
    await until('a day that can be chosen', async () => {
      const { days, focused } = await shown(page);
      if (days.includes(focused!)) return true;
      await page.press('ArrowRight');
      return false;
    });
    const day = (await shown(page)).focused!;
    await page.press('Enter');
    await landed(page, day);
    await page.press('End');
    await page.gone('button', 'Mais recentes');

    // The two ends.
    await openCalendar(page);
    await page.click('button', 'Primeira mensagem');
    await page.see('Lembrança 1');
    await page.see('Não há mensagens mais antigas guardadas.');
    await page.wheel(await history(page), 300);
    await until('the date on top', () =>
      page.run(() => !!document.querySelector('.day.on-top.shown')),
    );
    await page.clickOn(
      await page.run(() => document.querySelector<HTMLElement>('.day.on-top')!),
    );
    await page.click('button', 'Hoje');
    await page.gone('button', 'Mais recentes');
  },
);

scenario(
  'without a connection the calendar says so, and an older runtime has none',
  async (world) => {
    const [account] = world.accounts;
    // By itself the club has 18 hours, which late in the day are all of today.
    await account.order('years Clube 5000');
    const page = await world.open();
    // It has the last 25 days, so the month before always has days with nothing.
    await openChat(page, 'Capitão Cenoura');
    await openCalendar(page);
    await account.down();
    await page.press('PageUp');
    await page.see('Não deu para ler os dias desta conversa.');
    await account.up();
    await until(
      'the account to be back',
      async () => !(await page.sees('As mensagens podem estar atrasadas.')),
    );
    await page.click('button', 'Tentar de novo');
    await page.gone('button', 'Tentar de novo');
    // Read, and a day with nothing, which is not to say that nobody wrote.
    await page.find('button', /, nada guardado aqui$/);
    await page.press('Escape');
    await page.gone('dialog', calendar);

    await account.order('older');
    await openChat(page, 'Clube do Balão');
    const date = await dateOnTop(page);
    await page.clickAt(date.x, date.y);
    await page.drawn();
    await page.gone('dialog', calendar);
  },
);
