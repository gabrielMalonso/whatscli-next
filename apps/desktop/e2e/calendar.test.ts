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

/** Scrolls up until a date is on top, which today has none, and says where it is. */
async function dateOnTop(page: Page): Promise<{ x: number; y: number }> {
  const area = await history(page);
  return until('the date on top', async () => {
    const place = await page.run(() => {
      const date = document.querySelector('.day.on-top.shown');
      if (!date) return null;
      const { x, y, width, height } = date.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    if (!place) await page.wheel(area, -600);
    return place;
  });
}

async function openCalendar(page: Page): Promise<void> {
  const { x, y } = await dateOnTop(page);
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
          Math.abs(at - 7) <= 1.5 &&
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

    // Up and down from there, over more than a page.
    for (let step = 0; step < 12; step++) await scrollUp(page, 500);
    const area = await history(page);
    for (let step = 0; step < 26; step++) {
      const before = (await position(page))!;
      await page.wheel(area, 500);
      await staysAt(page, { ...before, bottom: before.bottom - 500 });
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
    const { days } = await monthsBack(page, 3);
    // The arrows stop at every day, so the names say which ones have something.
    await until('a day that can be chosen', async () => {
      const { focused } = await shown(page);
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
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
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
    // Read, and empty, which is not to say that nobody wrote.
    await page.find('button', /, nada guardado aqui$/);
    await page.press('Escape');
    await page.gone('dialog', calendar);

    await account.order('older');
    await openChat(page, 'Capitão Cenoura');
    const date = await dateOnTop(page);
    await page.clickAt(date.x, date.y);
    await page.drawn();
    await page.gone('dialog', calendar);
  },
);
