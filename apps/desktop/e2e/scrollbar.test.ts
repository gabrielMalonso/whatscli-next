import assert from 'node:assert/strict';
import { filter, history, openChat, position } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** The bar beside an area, and where the area is. */
const look = (page: Page, area: string) =>
  page.run((area) => {
    const element = document.querySelector(area)!;
    const bar = element.parentElement!.querySelector(':scope > scroll-bar');
    const place = element.getBoundingClientRect();
    const thumb = bar?.firstElementChild?.getBoundingClientRect();
    return {
      at: Math.round(element.scrollTop),
      view: element.clientHeight,
      // What the bar would take, if it took any.
      room: (element as HTMLElement).offsetWidth - element.clientWidth,
      right: place.right,
      top: place.top,
      thumb:
        bar?.matches('.shown') && thumb
          ? { x: thumb.x + thumb.width / 2, top: thumb.top, end: thumb.bottom }
          : null,
      over: bar?.matches('.over') ?? false,
    };
  }, area);

/** It goes a second after what woke it, which a slow machine can miss: each look wakes it again. */
const seen = (page: Page, area: string, wake: () => Promise<void>) =>
  until(`the bar of ${area}`, async () => {
    await wake();
    const { thumb, ...rest } = await look(page, area);
    return thumb && { ...rest, thumb };
  });
const gone = (page: Page, area: string) =>
  until(`no bar of ${area}`, () =>
    page.run(
      (area) =>
        !document
          .querySelector(area)!
          .parentElement!.querySelector(':scope > scroll-bar'),
      area,
    ),
  );

scenario(
  'the bar of the list takes no room, scrolls it, and opens no chat',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 480);
    await filter(page, 'Tudo');
    const list = '#chats';
    let x0 = 200;
    const before = await seen(page, list, () =>
      page.point({ x: x0++, y: 300 }),
    );
    assert.equal(before.room, 0);
    assert.equal(before.at, 0);

    // By hand, and back past the start.
    const { x, top, end } = before.thumb;
    const middle = (top + end) / 2;
    await page.point({ x, y: middle });
    await until('the thumb thicker', async () => (await look(page, list)).over);
    await page.point({ x, y: middle }, 'down');
    await page.point({ x: x - 100, y: middle + 40 });
    await until('the list lower', async () => (await look(page, list)).at > 40);
    await page.point({ x: x - 100, y: middle - 60 });
    await until('the start', async () => (await look(page, list)).at === 0);
    await page.point({ x: x - 100, y: middle - 60 }, 'up');

    // Below the thumb. It stays while the mouse is there.
    const below = { x, y: before.top + before.view - 12 };
    await page.point(below);
    await until('the bar', async () => (await look(page, list)).thumb);
    await page.point(below, 'down');
    await page.point(below, 'up');
    await until('a page lower', async () => (await look(page, list)).at > 40);
    // The wheel goes through it.
    const { at } = await look(page, list);
    await page.wheel(below, -40);
    await until('the wheel', async () => (await look(page, list)).at < at);
    assert.ok((await look(page, list)).thumb);

    await page.point({ x: 30, y: 460 });
    await gone(page, list);
    // Nothing of it reached a row.
    assert.equal(
      await page.run(() => document.querySelector('.conversation')),
      null,
    );
  },
);

scenario(
  'dragging the bar of the messages up brings older ones, and the reading goes on from there',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    await page.resize(960, 480);
    const area = '.area';
    const over = await history(page);
    const { thumb, room } = await seen(page, area, () =>
      page.wheel(over, -100),
    );
    assert.equal(room, 0);
    const y = (thumb.top + thumb.end) / 2;
    // It stays while the mouse is on it.
    await page.point({ x: thumb.x, y });
    await until('the thumb thicker', async () => (await look(page, area)).over);
    await page.point({ x: thumb.x, y }, 'down');
    const rows = () =>
      page.run(() => document.querySelectorAll('.area [data-key]').length);
    const count = await rows();
    const first = await position(page);
    await page.point({ x: thumb.x, y: y - 300 });
    await until('older messages', async () => (await rows()) > count);
    await page.drawn();
    // They came above: the place is no longer the start, though the mouse did not move.
    const { at } = await look(page, area);
    assert.ok(at > 100, `at ${at}`);
    assert.notEqual((await position(page))!.key, first!.key);
    const kept = (await position(page))!;
    await page.point({ x: thumb.x, y: y - 299 });
    await page.drawn();
    // A pixel of the mouse is a little of the chat, not a jump to where the thumb was.
    assert.ok(Math.abs((await look(page, area)).at - at) < 100);
    assert.ok(await position(page, kept.key));
    await page.point({ x: thumb.x, y: y - 299 }, 'up');
  },
);
