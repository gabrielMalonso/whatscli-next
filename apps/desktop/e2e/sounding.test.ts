import assert from 'node:assert/strict';
import {
  chooseAccount,
  findChat,
  goTo,
  openChat,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const samples = 'Mostruário de Mensagens';
const play = 'Tocar o som da figurinha';
const stop = 'Parar o som da figurinha';

/** The player of the app is in no page, so it is caught as it plays. */
const catchPlayer = (page: Page) =>
  page.run(() => {
    const { prototype } = HTMLMediaElement;
    const { play } = prototype;
    prototype.play = function (this: HTMLMediaElement) {
      Object.assign(window, { heard: this });
      return play.call(this);
    };
  });
const state = (page: Page, of: Element) =>
  page.run(
    (of) =>
      of.closest('.sticker, .keeps')!.querySelector<HTMLElement>('.speaker')!
        .dataset.state,
    of,
  );

/** The two of the invented messages that have a sound: a drum and a stopwatch. */
async function openStickers(page: Page): Promise<Element[]> {
  await page.resize(960, 900);
  await goTo(page, samples, 'Resposta a algo que não está aqui');
  return until('both stickers', async () => {
    const all = await page.all('button', play);
    return all.length === 2 && all;
  });
}

/** The hand of the stopwatch goes around once in this time, in steps. */
const around = 13;
const step = 0.05;
/**
 * How far the picture may be from its sound, in milliseconds, besides what the machine held it back:
 * where the page is not drawn in time, the web view shows each picture later, and skips none. A
 * pause can cost less than it lasts, so a busy machine checks the end less closely than a free one.
 */
const limit = 80;

scenario(
  'the picture of a sticker begins with its sound, and goes on with it to the end',
  async (world) => {
    const page = await world.open();
    const [, watch] = await openStickers(page);
    // Where a click would have it.
    await page.hover(watch!);
    await page.drawn();
    const box = await page.run((watch) => {
      const { left, top, width } = watch.getBoundingClientRect();
      const [x, y] = [Math.round(left), Math.round(top)];
      return { x: x + screenX, y: y + screenY, width: Math.round(width) };
    }, watch!);
    await catchPlayer(page);
    await page.run(() => {
      const times: [at: number, sound: number][] = [];
      Object.assign(window, { times });
      const look = () => {
        const { heard } = window as unknown as { heard?: HTMLMediaElement };
        if (heard?.src) times.push([Date.now(), heard.currentTime]);
        requestAnimationFrame(look);
      };
      look();
    });

    /** Each time that the picture changed, with the second that it shows. */
    const changes: { at: number; shows: number }[] = [];
    let last = -1;
    const end = Date.now() + 25_000;
    const { width } = box;
    let playing = false;
    const filming = world.film({ ...box, height: width }, ({ at, pixels }) => {
      let [right, down] = [0, 0];
      for (let y = 0; y < width; y++)
        for (let x = 0; x < width; x++) {
          const pixel = (y * width + x) * 4;
          const [blue, green, red] = pixels.subarray(pixel, pixel + 3);
          if (red! < 200 || green! > 70 || blue! > 70) continue;
          // From the middle of its face.
          right += x + 0.5 - width / 2;
          down += y + 0.5 - (width * 290) / 512;
        }
      const turn = (Math.atan2(right, -down) / (2 * Math.PI) + 1) % 1;
      const shows = (Math.round((turn * around) / step) * step) % around;
      if (Math.abs(shows - last) > step / 2) changes.push({ at, shows });
      last = shows;
      return playing || at > end;
    });
    await page.clickOn(watch!);
    await page.find('button', stop);
    await until(
      'its end',
      async () => (await state(page, watch!)) === 'still',
      20_000,
    );
    playing = true;
    await filming;

    const times = await page.run(
      () => (window as unknown as { times: [number, number][] }).times,
    );
    const heardAt = (at: number): number | null => {
      const next = times.findIndex(([time]) => time >= at);
      if (next < 1) return null;
      const [[before, from], [after, to]] = [times[next - 1]!, times[next]!];
      return to > from
        ? from + ((at - before) / (after - before)) * (to - from)
        : null;
    };
    const middle = (some: number[]): number =>
      some.sort((one, other) => one - other)[some.length >> 1]!;
    const [first, heardFirst] = times.find(([, sound]) => sound > 0)!;
    const begun = first - heardFirst * 1000;
    /** How long the page was not drawn until then, in the pauses longer than a step. */
    const heldBack = (at: number): number =>
      times.reduce((all, [time], index) => {
        const before = Math.max(begun, times[index - 1]?.[0] ?? begun);
        const pause = Math.min(time, at) - before;
        return all + Math.max(0, pause - step * 1000);
      }, 0);
    /** How much later than its sound each picture came, in milliseconds. */
    const late = changes.flatMap(({ at, shows }) => {
      const heard = at < first ? null : heardAt(at);
      if (heard === null) return [];
      const by = (heard - shows) * 1000;
      return [{ heard, by, own: by - heldBack(at) }];
    });
    const isWithIt = (when: string, from: number, to: number) => {
      const some = late.filter(({ heard }) => heard > from && heard < to);
      assert.ok(some.length > 5, `${some.length} pictures at the ${when}`);
      const frames = times.flatMap(([time, sound], index) =>
        index && sound > from && sound < to
          ? [time - times[index - 1]![0]]
          : [],
      );
      // A picture waits for its turn, half a frame, and for the next one to be on screen.
      const wait = 1.5 * Math.max(0, middle(frames) - 1000 / 60);
      const by = middle(some.map((one) => one.by));
      const own = middle(some.map((one) => one.own)) - wait;
      const words = `${Math.round(by)} ms after its sound at the ${when}, ${Math.round(own)} without what the machine took`;
      process.stdout.write(`The picture comes ${words}.\n`);
      assert.ok(own < limit && by > -limit, words);
    };
    isWithIt('beginning', 0, 1.5);
    isWithIt('end', 11, 12.9);
  },
);

scenario(
  'a sticker that leaves is in sight for a last moment, as one pixel that takes no press',
  async (world) => {
    const page = await world.open();
    await openStickers(page);
    await page.run(() => {
      const last: string[] = [];
      Object.assign(window, { last });
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes)
          for (const node of addedNodes) {
            if (!(node instanceof HTMLImageElement)) continue;
            const { top, left, width, height } = node.getBoundingClientRect();
            const { pointerEvents } = getComputedStyle(node);
            last.push([top, left, width, height, pointerEvents].join());
          }
      }).observe(document.body, { childList: true });
    });
    await openChat(page, 'Clube do Balão');
    // At least the two that move.
    await until('the stickers to leave', () =>
      page.run(() => {
        const { last } = window as unknown as { last: string[] };
        return (
          last.length > 1 && last.every((place) => place === '0,0,1,1,none')
        );
      }),
    );
    await until('nothing to be left', () =>
      page.run(() => !document.querySelector('body > img')),
    );
  },
);

scenario(
  'one sound plays at a time, and stops with a click, out of sight and at its end',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const [drum, watch] = await openStickers(page);
    const states = () =>
      Promise.all([drum!, watch!].map((one) => state(page, one)));
    const are = (...wanted: string[]) =>
      until(`${wanted}`, async () => `${await states()}` === `${wanted}`);
    await are('still', 'still');
    await page.clickOn(watch!);
    await are('still', 'sounds');
    // Only the end of the drum ends by itself here: the stopwatch takes 13 seconds.
    await page.clickOn(drum!);
    await are('sounds', 'still');
    await are('still', 'still');

    await page.clickOn(watch!);
    await are('still', 'sounds');
    await page.press('Enter');
    await are('still', 'still');
    await page.press('Enter');
    await are('still', 'sounds');
    // Its picture stops where nobody sees it, and would come back out of time.
    await page.run((watch) => {
      const area = watch.closest('.area')!;
      area.scrollBy(0, -area.clientHeight);
    }, watch!);
    await are('still', 'still');

    await account.order('stickers sound-gone');
    await page.run((watch) => {
      watch.scrollIntoView({ block: 'center' });
    }, watch!);
    // They came with their pictures, so it is still here.
    await page.clickOn(watch!);
    await are('still', 'sounds');
    await openChat(page, 'Capitão Cenoura');
    await until('silence', () =>
      page.run(() => !document.querySelector('.speaker')),
    );
    await goTo(page, samples, 'Resposta a algo que não está aqui');
    const again = await page.find('button', play);
    assert.deepEqual(await page.all('button', stop), []);
    // Nobody is told before asking. The files of the other visit left with it.
    assert.equal(await page.sees('O som não existe mais'), false);
    await page.clickOn(again);
    await page.see('O som não existe mais');
    await account.order('stickers sound');
    await page.click('button', 'O som não existe mais. Tentar de novo');
    await page.find('button', stop);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the speaker of the panel only plays, and a sticker never goes mute by itself',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const openPanel = async () => {
      await page.click('button', 'Figurinhas');
      const panel = await page.find('dialog', 'Figurinhas');
      const cell = await page.find('button', 'Enviar figurinha: Tambor', panel);
      // It has a speaker once its picture is there.
      await page.find('button', 'Tocar o som de Tambor', panel);
      return { panel, cell };
    };
    const { panel, cell } = await openPanel();
    await page.click('button', 'Tocar o som de Cronômetro', panel);
    await page.find('button', 'Parar o som de Cronômetro', panel);
    await page.click('button', 'Tocar o som de Tambor', panel);
    await until(
      'its sound',
      async () => (await state(page, cell)) === 'sounds',
    );
    await page.find('button', 'Tocar o som de Cronômetro', panel);
    assert.deepEqual(account.actions, []);

    const sent = () =>
      account.actions.map(({ command, withoutSound }) => [
        command,
        withoutSound,
      ]);
    await page.clickOn(cell);
    await page.gone('dialog', 'Figurinhas');
    // It is there with its speaker, and is heard only when somebody asks. Once listed it has its
    // own files, of which the app has the picture already.
    const listed = await until('it, listed', () =>
      page.run(() =>
        document.querySelector(
          '.entry:last-child:not([data-key^=whatscli-desktop]) .sticker > button:not(.just-sent)',
        ),
      ),
    );
    assert.equal(await state(page, listed), 'still');
    await page.clickOn(listed);
    await until(
      'its sound',
      async () => (await state(page, listed)) === 'sounds',
    );
    assert.deepEqual(sent(), [['send-sticker', undefined]]);

    await account.order('stickers sound-gone');
    await page.clickOn((await openPanel()).cell);
    await page.see('Não enviada: o som da figurinha não veio.');
    await page.click('button', 'Tentar de novo');
    await until('the second refusal', () => account.actions.length === 3);
    await page.click('button', 'Enviar sem som');
    await until('it', () => account.actions.length === 4);
    assert.deepEqual(sent().slice(1), [
      ['send-sticker', undefined],
      ['send-sticker', undefined],
      ['send-sticker', true],
    ]);
    assert.equal(new Set(account.actions.map(({ key }) => key)).size, 4);
    await until('the mute one, listed', () =>
      page.run(
        () =>
          !!document.querySelector(
            '.entry:last-child:not([data-key^=whatscli-desktop]) .sticker > img:not(.just-sent)',
          ),
      ),
    );

    // Beside the list, one whose picture is not here is said in one line, with the speaker.
    await openChat(page, 'Clube do Balão');
    await page.hover(await findChat(page, /^Capitão Cenoura/));
    const lines = await until('the card', () =>
      page.run(() => {
        const line = document
          .querySelector('.peeked [aria-label="Com som"]')
          ?.closest('.aside');
        return line ? line.getClientRects().length : null;
      }),
    );
    assert.equal(lines, 1);

    // An older runtime says nothing of sounds.
    await other.order('older');
    await chooseAccount(page, other.name);
    await goTo(page, samples, 'Resposta a algo que não está aqui');
    await until('the stickers', () =>
      page.run(() => document.querySelectorAll('.sticker > img').length > 1),
    );
    assert.deepEqual(await page.all('button', play), []);
  },
  { actions: ['send-sticker'] },
);
