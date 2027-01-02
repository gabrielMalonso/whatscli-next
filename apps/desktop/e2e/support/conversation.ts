import assert from 'node:assert/strict';
import { movedRow } from './page.ts';
import type { Element, Page } from './page.ts';
import { until } from './until.ts';

/** A message and where its lower edge is, from the top of the visible part of the history. */
export type Reading = { key: string; bottom: number };

/**
 * The row of a chat, scrolling down to it. The list draws only the rows near the screen, and which
 * ones they are changes with the letters of the system and the height of the window.
 */
export const findChat = (page: Page, name: RegExp): Promise<Element> =>
  until(`the row of ${name}`, async () => {
    const row = await page.first('option', name);
    if (row) return row;
    await page.run(() => {
      const rows = document.querySelector('#chats');
      if (!rows) return;
      const { scrollTop, clientHeight, scrollHeight } = rows;
      const atEnd = scrollTop + clientHeight >= scrollHeight - 1;
      rows.scrollTop = atEnd ? 0 : scrollTop + clientHeight / 2;
    });
    // Until then its rows are of the place before, and one found there would go.
    await page.drawn();
    return undefined;
  });

/**
 * Looks at the newest message sent from here in every frame, from now on. What it returns gives all
 * the heights that its bubble had, and whether its photo was ever gone.
 */
export async function watchNewest(
  page: Page,
): Promise<() => Promise<{ heights: number[]; bare: boolean }>> {
  await page.run(() => {
    const seen = { heights: [] as number[], bare: false };
    Object.assign(window, { seen });
    const first = [...document.querySelectorAll('.entry')].at(-1);
    const look = () => {
      const row = [...document.querySelectorAll('.entry')].at(-1)!;
      const bubble = row.querySelector<HTMLElement>('.bubble');
      if (bubble && row !== first) {
        if (!seen.heights.includes(bubble.offsetHeight))
          seen.heights.push(bubble.offsetHeight);
        const photo = row.querySelector('.photo');
        seen.bare ||=
          !!photo &&
          ![...photo.querySelectorAll('img:not(.thumbnail)')].some(
            (one) =>
              one.checkVisibility() && (one as HTMLImageElement).complete,
          );
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return () =>
    page.run(
      () =>
        (window as unknown as { seen: { heights: number[]; bare: boolean } })
          .seen,
    );
}

/** Clicks the row of a chat. What comes meanwhile can take it out of what the list draws. */
const clickChat = (page: Page, name: RegExp): Promise<true> =>
  until(
    `a click on the row of ${name}`,
    async () => {
      await page.clickOn(await findChat(page, name));
      return true as const;
    },
    undefined,
    movedRow,
  );

/**
 * What a person does in the list and in a conversation, over the page. Both accounts have some
 * chats of the same name and hour: in the list of all, say whose it is.
 */
export async function openChat(
  page: Page,
  name: string,
  account = '',
): Promise<void> {
  await clickChat(page, new RegExp(`^${name}.*${account}`));
  await inConversation(page, name);
}

export async function inConversation(page: Page, name: string): Promise<void> {
  await page.find('region', name);
  await until(`the messages of ${name}`, () => position(page));
  // Their rows can change of height when this is known, and with it every place.
  await until(
    'what agents sent',
    async () => !(await page.sees('ainda não se sabe quais mensagens')),
  );
}

export async function chooseAccount(page: Page, name: string): Promise<void> {
  // The name of the button of all accounts can hold those of the ones that are missing.
  await page.click('button', new RegExp(`^${name}`));
}

/** Shows only some of the chats of the list. */
export async function filter(page: Page, name: string): Promise<void> {
  await page.click('button', /^Filtro: /);
  await page.click('menuitemradio', new RegExp(`^${name}`));
}

export const finder = 'Buscar conversas, mensagens e ações';

/** In the search window, in place of what was searched for before. */
export async function search(page: Page, text: string): Promise<Element> {
  await page.press('Control', 'k');
  const window = await page.find('dialog', finder);
  await page.type(text);
  return window;
}

/** Opens a chat that can be far down the list, where the list draws nothing yet. */
export async function searchChat(page: Page, name: string): Promise<void> {
  // Without accents, which the driver cannot type after a right click.
  await search(page, name.normalize('NFD').replace(/\p{M}/gu, ''));
  await openChat(page, name);
}

export const history = (page: Page): Promise<Element> =>
  page.find('region', 'Mensagens');

/** Where a message is, or the first one on screen without a key. */
export function position(page: Page, key?: string): Promise<Reading | null> {
  return page.run((key) => {
    const area = document.querySelector(
      '[role=region][aria-label="Mensagens"]',
    );
    if (!area) return null;
    const top = area.getBoundingClientRect().top;
    for (const row of area.querySelectorAll<HTMLElement>('[data-key]')) {
      const bottom = row.getBoundingClientRect().bottom - top;
      if (key === null ? bottom > 0 : row.dataset.key === key)
        return { key: row.dataset.key!, bottom };
    }
    return null;
  }, key ?? null);
}

/** The key of the message in this row. */
export const keyOf = (page: Page, row: Element): Promise<string> =>
  page.run((row) => row.dataset.key!, row);

/** Where the message of this row is. */
export const placeOf = async (page: Page, row: Element): Promise<Reading> =>
  (await position(page, await keyOf(page, row)))!;

/** Waits for the message to be where it should. A pixel is what rounding can take. */
export async function staysAt(page: Page, wanted: Reading): Promise<void> {
  let last: Reading | null = null;
  await until('the message to be in its place', async () => {
    last = await position(page, wanted.key);
    return last !== null && Math.abs(last.bottom - wanted.bottom) <= 1.5;
  }).catch((error: unknown) => {
    assert.deepEqual(last, wanted, String(error));
  });
}

/** Scrolls up a little, and waits for the messages to have moved by exactly that. */
export async function scrollUp(page: Page, pixels = 300): Promise<void> {
  // Older messages load near the top. Without them there is nothing to scroll to.
  await until('room to scroll up', () =>
    page.run(
      (pixels) =>
        document.querySelector('[role=region][aria-label="Mensagens"]')!
          .scrollTop > pixels,
      pixels,
    ),
  );
  await page.drawn();
  const before = (await position(page))!;
  await page.wheel(await history(page), -pixels);
  await staysAt(page, { ...before, bottom: before.bottom + pixels });
}

/** The text of the last message in the document, and what its tick says. */
export const lastRow = (page: Page) =>
  page.run(() => {
    const area = document.querySelector(
      '[role=region][aria-label="Mensagens"]',
    );
    const row = [...area!.querySelectorAll<HTMLElement>('[data-key]')].at(-1);
    return row
      ? {
          text: row.innerText,
          tick: row
            .querySelector('.meta [aria-label]')
            ?.getAttribute('aria-label'),
        }
      : null;
  });

/** The last message has these words, if any, and arrived. */
export const delivered = (page: Page, words = '') =>
  until(`${words || 'the last message'} to be delivered`, async () => {
    const row = await lastRow(page);
    return row?.text.includes(words) && row.tick === 'Entregue';
  });

/** Whether the last message in the document has this text and is whole on screen. */
export async function seesLast(page: Page, text: string): Promise<void> {
  await until(`"${text}" at the end of the screen`, () =>
    page.run((text) => {
      const area = document.querySelector(
        '[role=region][aria-label="Mensagens"]',
      )!;
      const row = [...area.querySelectorAll<HTMLElement>('[data-key]')].at(-1);
      if (!row?.innerText.includes(text)) return false;
      // What still moves is not where a click would look for it.
      if (area.getAnimations().some(({ playState }) => playState === 'running'))
        return false;
      const [inner, outer] = [row, area].map((element) =>
        element.getBoundingClientRect(),
      );
      return inner!.top >= outer!.top - 1 && inner!.bottom <= outer!.bottom + 1;
    }, text),
  );
}

/** Whether the message with this text is on screen, not only in the document. */
export async function seesMessage(page: Page, text: string): Promise<void> {
  await until(`the message "${text}" on screen`, () =>
    page.run((text) => {
      const area = document.querySelector(
        '[role=region][aria-label="Mensagens"]',
      );
      if (!area) return false;
      if (area.getAnimations().some(({ playState }) => playState === 'running'))
        return false;
      const { top, bottom } = area.getBoundingClientRect();
      return [...area.querySelectorAll<HTMLElement>('[data-key]')].some(
        (row) => {
          const place = row.getBoundingClientRect();
          return (
            row.innerText.includes(text) &&
            place.top >= top - 1 &&
            place.bottom <= bottom + 1
          );
        },
      );
    }, text),
  );
}

/** The row of the message with this text. */
export const messageWith = (page: Page, text: string): Promise<Element> =>
  until(`the message "${text}"`, () =>
    page.run(
      (text) =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[role=region][aria-label="Mensagens"] [data-key]',
          ),
        ].find((row) => row.innerText.includes(text)) ?? null,
      text,
    ),
  );

/** Its bubble, where a click is on nothing that acts. */
export const wordsOf = async (page: Page, text: string): Promise<Element> =>
  page.run(
    (row) => row.querySelector('.bubble')!,
    await messageWith(page, text),
  );

/** Goes to a message of a chat by its words, through the search. */
export async function goTo(
  page: Page,
  chat: string,
  words: string,
): Promise<Element> {
  await search(page, words);
  await page.click('option', new RegExp(words));
  await inConversation(page, chat);
  await seesMessage(page, words);
  return messageWith(page, words);
}

/** The bubble of the account's newest message. */
export const newestOwn = (page: Page): Promise<Element> =>
  until('a message of the account', () =>
    page.run(
      () =>
        [...document.querySelectorAll('.bubble')].findLast((bubble) =>
          bubble.querySelector(
            '[aria-label="Enviada"], [aria-label="Entregue"], [aria-label="Lida"]',
          ),
        ) ?? null,
    ),
  );

/** What the text box holds. */
export const draft = (page: Page): Promise<string> =>
  page.run(() => document.querySelector('textarea')!.value);

/** The words that match are inside, and each one is whole on its line. */
export async function onOneLine(
  page: Page,
  inside: Element,
  words: string,
): Promise<void> {
  const lines = await page.run(
    (inside, words) => {
      const found: number[] = [];
      const texts = document.createTreeWalker(inside, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode as Text;
        if (!new RegExp(`^${words}$`).test(text.data)) continue;
        const range = document.createRange();
        range.selectNode(text);
        const tops = [...range.getClientRects()].map(({ top }) => top);
        found.push(new Set(tops).size);
      }
      return found;
    },
    inside,
    words,
  );
  assert.ok(lines.length > 0, `nothing says ${words}`);
  assert.deepEqual([...new Set(lines)], [1], `${words} is broken`);
}

/** Nothing goes past the right edge of the window, but in the row of photos, which scrolls. */
export async function fits(page: Page): Promise<void> {
  const past = () =>
    page.run(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[role=region][aria-label="Mensagens"], [data-key], h1, h2, header, button:not(.others > *), textarea, [role=option]',
        ),
      ]
        .filter((element) => element.checkVisibility())
        .filter(
          (element) =>
            element.getBoundingClientRect().right > innerWidth + 1 ||
            (element.matches('[role=region][aria-label="Mensagens"]') &&
              element.scrollWidth > element.clientWidth),
        )
        .map((element) => element.outerHTML.slice(0, 120)),
    );
  let outside: string[] = [];
  // What is in a panel comes from beyond that edge, so one look can be too early.
  await until('everything inside the window', async () => {
    outside = await past();
    return outside.length === 0;
  }).catch((error: unknown) => {
    assert.deepEqual(outside, []);
    throw error;
  });
}
