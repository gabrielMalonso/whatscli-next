import assert from 'node:assert/strict';
import {
  chooseAccount,
  fits,
  goTo,
  openChat,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** As the Rust side does on macOS, where the system draws the buttons of the window over the page. */
const showButtons = (page: Page, over: boolean) =>
  page.run((over) => {
    const { classList } = document.documentElement;
    classList.add('macos');
    classList.toggle('window-buttons', over);
  }, over);

/**
 * What is written or can be clicked where the buttons of the window are: 80 px of the strip, which
 * is 56 px of the screen, whatever the zoom is.
 */
const underButtons = (page: Page, zoom = 1): Promise<string[]> =>
  page.run((zoom) => {
    const [width, height] = [80 / zoom, 56 / zoom];
    return (
      [
        ...document.querySelectorAll<HTMLElement>(
          'button, input, textarea, h1, h2, p, .closing, time, img, [role=option], .viewer .file, dialog:modal:not(.viewer), .reading-pane, .details, .options',
        ),
      ]
        .filter((element) =>
          element.checkVisibility({ visibilityProperty: true }),
        )
        // Behind a window that takes all of it, or scrolled out of the bar.
        .filter((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          if (right <= 0 || bottom <= 0 || left >= width || top >= height)
            return false;
          // In the middle of what is there, because a corner is not of the element.
          const over = document.elementsFromPoint(
            (Math.max(left, 0) + Math.min(right, width)) / 2,
            (Math.max(top, 0) + Math.min(bottom, height)) / 2,
          );
          return over.some((one) => element.contains(one));
        })
        .map((element) => element.outerHTML.slice(0, 120))
    );
  }, zoom);

/** Each step of the zoom, down and up, and back. */
const zooms = [
  ['-', 0.9],
  ['-', 0.8],
  ['0', 1],
  ['+', 1.1],
  ['+', 1.25],
  ['+', 1.5],
  ['0', 1],
] as const;

/** The system draws its buttons in the same size with any zoom, which the Rust side also says. */
async function zoomTo(
  page: Page,
  key: string,
  zoom: number,
  width: number,
): Promise<void> {
  await page.press('Control', key);
  await page.run((zoom) => {
    document.documentElement.style.setProperty('--zoom', `${zoom}`);
  }, zoom);
  await until('the zoom', () =>
    page.run((wide) => innerWidth === wide, Math.floor(width / zoom)),
  );
}

/** What is in the strip in each place, which has its middle there. */
const inStrip = {
  list: '.list > header :is(h1, .icon:not(.filter .icon))',
  chat: '.conversation > header :is(.avatar, .who, .find .icon)',
  back: '.back .icon',
  panel: '.panel > header :is(h2, .icon)',
  settings: '.settings header :is(h1, h2, .icon)',
  photo: '.viewer > header :is(time, .icon)',
  file: '.viewer > header :is(.file, .icon)',
  accounts: '.account:first-child',
};
type InStrip = keyof typeof inStrip;

/**
 * What has not its middle in that of the strip, by more than half a px of the page, and what is
 * not there at all. `half` is where that is.
 */
const offMiddle = (
  page: Page,
  names: readonly InStrip[],
  half: number,
): Promise<string[]> =>
  page.run(
    (selectors, half) =>
      selectors.flatMap((selector) => {
        const shown = [...document.querySelectorAll(selector)].filter(
          (element) => element.checkVisibility({ visibilityProperty: true }),
        );
        if (!shown.length) return [`nothing is ${selector}`];
        return shown.flatMap((element) => {
          const { top, bottom } = element.getBoundingClientRect();
          const middle = (top + bottom) / 2;
          return Math.abs(middle - half) > 0.51
            ? [`${middle}, not ${half}: ${element.outerHTML.slice(0, 90)}`]
            : [];
        });
      }),
    names.map((name) => inStrip[name]),
    half,
  );

/** What of the panes does not go to the edges of the window, and what is wrong with the line. */
const apart = (page: Page, strip: number): Promise<string[]> =>
  page.run((strip) => {
    const found: string[] = [];
    const off = (what: string, value: number, wanted: number) => {
      // The page has a part of a px less than the window with some zooms.
      if (Math.abs(value - wanted) > 1) found.push(`${what}: ${value}`);
    };
    for (const name of ['.reading-pane', '.panel', '.options', '.details']) {
      const pane = document.querySelector(name);
      if (!pane?.checkVisibility({ visibilityProperty: true })) continue;
      const { top, right, bottom } = pane.getBoundingClientRect();
      off(`${name} top`, top, name === '.details' ? strip + 1 : 0);
      off(`${name} right`, right, innerWidth);
      off(`${name} bottom`, bottom, innerHeight);
      const look = getComputedStyle(pane);
      off(`${name} corner`, parseFloat(look.borderTopRightRadius), 0);
      off(`${name} outline`, 2 * parseFloat(look.borderTopWidth), 0);
    }
    // One line under the strip and one beside the accounts. They meet, and neither goes further.
    const accounts = document
      .querySelector('.accounts')!
      .getBoundingClientRect();
    for (const [name, wanted] of [
      ['::before', [strip, 0, null, accounts.right]],
      ['::after', [strip, null, 0, accounts.right - 1]],
    ] as const) {
      const line = getComputedStyle(document.querySelector('.layout')!, name);
      const sides = [line.top, line.right, line.bottom, line.left];
      wanted.forEach((far, side) => {
        const value = parseFloat(sides[side]!);
        if (far !== null && !(Math.abs(value - far) < 0.1))
          found.push(`${name} ${side}: ${value}, not ${far}`);
      });
      // One px of the screen, which is from 0.67 to 1.25 of the page with a zoom.
      const thick = parseFloat(
        name === '::before' ? line.borderTopWidth : line.width,
      );
      if (!(thick > 0.6 && thick < 1.3))
        found.push(`${name} is ${thick} px thick`);
    }
    // As much room on each side of the rows.
    const side =
      document.querySelector('.settings') ?? document.querySelector('.place')!;
    const { left } = side.getBoundingClientRect();
    off('what is beside the accounts', left, accounts.right);
    const row = document.querySelector('.settings nav, .list .block');
    if (row?.checkVisibility({ visibilityProperty: true })) {
      const { left: from, right: to } = row.getBoundingClientRect();
      const pane = [...document.querySelectorAll('.reading-pane, .options')]
        .filter((one) => one.checkVisibility({ visibilityProperty: true }))
        .at(-1);
      off('before the rows', from - left, 8);
      const end = pane?.getBoundingClientRect().left ?? innerWidth;
      // One pane at a time in a narrow window.
      off('after the rows', (end > to ? end : innerWidth) - to, 8);
    }
    const [first, second] = document.querySelectorAll('.account');
    const buttons =
      document.documentElement.classList.contains('window-buttons');
    const below = buttons ? first : second;
    if (document.querySelector('.accounts')!.scrollTop === 0)
      off('accounts', below!.getBoundingClientRect().top, strip + 9);
    return found;
  }, strip);

/** Where in the strip a press does not take the window, and nothing says why: no button, no name. */
const heldFast = (page: Page): Promise<string[]> =>
  page.run(() => {
    const found = new Set<string>();
    for (let x = 1; x < innerWidth; x += 5)
      for (let y = 1; y < 56; y += 9) {
        const element = document.elementFromPoint(x, y)!;
        if (element.closest('button, h2, .detail')) continue;
        const press = (type: string) =>
          element.dispatchEvent(
            new MouseEvent(type, { bubbles: true, cancelable: true }),
          );
        if (press('mousedown')) found.add(`${element.className} at ${x},${y}`);
        press('mouseup');
      }
    return [...found];
  });

const sizes = [
  [960, 640],
  [480, 640],
  [480, 320],
] as const;

scenario(
  'on macOS, nothing is under the buttons of the window, and full screen takes only their place away',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Clube', 'Quem vem?');
    const page = await world.open();
    const clear = async (where: string) => {
      for (const [width, height] of sizes) {
        await page.resize(width, height);
        assert.deepEqual(await underButtons(page), [], `${where}, ${width}`);
        await fits(page);
      }
      await page.resize(960, 640);
    };
    const firstTop = () =>
      page.run(
        () => document.querySelector('.account')!.getBoundingClientRect().top,
      );
    const system = await firstTop();
    assert.notDeepEqual(await underButtons(page), [], 'the check finds them');
    await showButtons(page, true);
    await clear('the list');
    // Below the strip then, and in the middle of it before.
    assert.equal(system, 4);
    assert.equal(await firstTop(), 65);

    for (const [key, zoom] of zooms) {
      await zoomTo(page, key, zoom, 960);
      assert.deepEqual(await underButtons(page, zoom), [], `zoom ${zoom}`);
    }

    // More accounts than fit scroll below the buttons, not under them.
    await page.resize(480, 320);
    await page.run(() => {
      const bar = document.querySelector('.accounts')!;
      bar.scrollTop = bar.scrollHeight;
    });
    assert.ok((await firstTop()) < 65, 'the bar scrolls');
    assert.equal(
      await page.run(
        () => document.querySelector('.accounts')!.getBoundingClientRect().top,
      ),
      57,
    );
    await page.resize(960, 640);

    await chooseAccount(page, 'Todas as contas');
    await clear('all the accounts');
    await chooseAccount(page, world.stopped);
    await page.see('Estado');
    await clear('an account without a runtime');

    await chooseAccount(page, account.name);
    await openChat(page, 'Capitão Cenoura');
    await clear('a chat');
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await clear('the settings');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');

    await page.rightClick(await wordsOf(page, 'Que horas a loja fecha hoje?'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('button', 'Encaminhar');
    await page.find('dialog', 'Encaminhar mensagem para');
    await clear('a window over it');
    await page.press('Escape');
    await page.gone('dialog', 'Encaminhar mensagem para');
    await page.press('Escape');

    const answer = account.holdAnswersTo('send');
    await page.type('oi');
    await page.press('Enter');
    await until('the send', () => account.actions.length === 1);
    await world.pressClose();
    await page.see('Feche de novo para sair assim mesmo.');
    await clear('the notice of closing');
    answer();

    const photo = await goTo(page, 'Mostruário de Mensagens', 'Uma foto com');
    await page.click('button', 'Abrir a foto', photo);
    await page.find('dialog', 'Foto');
    await clear('a photo');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    const chat = 'Mostruário de Mensagens';
    const paper = await goTo(page, chat, 'celular ainda tem este');
    await page.click('button', /^Abrir antigo/, paper);
    await page.find('dialog', 'antigo.pdf');
    await clear('a file');
    await page.click('button', 'Fechar');
    await page.gone('dialog', 'antigo.pdf');
    await page.press('Control', 'k');
    await page.find('dialog', 'Buscar conversas, mensagens e ações');
    await clear('the search window');
    await page.press('Escape');
    await page.gone('dialog', 'Buscar conversas, mensagens e ações');

    // Full screen.
    const width = () =>
      page.run(() => document.querySelector<HTMLElement>('.list')!.offsetWidth);
    const before = await width();
    await showButtons(page, false);
    assert.equal(await firstTop(), system);
    assert.equal(await width(), before);
  },
  { actions: ['send'] },
);

/** Everywhere that the screen is: wide, narrow and low, with the buttons in each zoom, and without. */
async function check(
  page: Page,
  where: string,
  wide: readonly InStrip[],
  narrow = wide,
  /** Not over a photo or a file, which have their own. */
  steps: readonly (typeof zooms)[number][] = zooms,
): Promise<void> {
  for (const [width, height, names] of [
    [1280, 800, wide],
    [480, 800, narrow],
  ] as const) {
    await page.resize(width, height);
    const said = `${where}, ${width}`;
    await showButtons(page, false);
    const all = [...names, 'accounts'] as const;
    assert.deepEqual(await offMiddle(page, all, 28), [], said);
    assert.deepEqual(await apart(page, 56), [], said);
    await page.resize(width, 400);
    assert.deepEqual(await offMiddle(page, all, 28), [], `${said}, low`);
    assert.deepEqual(await apart(page, 56), [], `${said}, low`);
    await showButtons(page, true);
    assert.deepEqual(await offMiddle(page, names, 28), [], `${said}, low, mac`);
    await page.resize(width, height);
    assert.deepEqual(await heldFast(page), [], said);
    await fits(page);
    for (const [key, zoom] of steps) {
      await zoomTo(page, key, zoom, width);
      // Never less than a photo and the room around it take.
      const strip = Math.max(56 / zoom, 48);
      const zoomed = `${said}, zoom ${zoom}`;
      assert.deepEqual(await offMiddle(page, names, strip / 2), [], zoomed);
      assert.deepEqual(await apart(page, strip), [], zoomed);
    }
  }
  await page.resize(1280, 800);
}

/** The filter stands on the line of the name, whole, however long that is. */
async function filterBeside(page: Page, where: string): Promise<void> {
  const long = 'Oficina de Bicicletas do Bairro de Cima e Arredores';
  const found = await page.run((long) => {
    const [title, filter, button] = ['h1', '.filter', ':scope > button'].map(
      (part) => document.querySelector('.list > header')!.querySelector(part)!,
    ) as [HTMLElement, HTMLElement, HTMLElement];
    const measure = () => {
      // Where the letters of each one stand.
      const feet = [title, filter].map((element) => {
        const letters = document.createRange();
        letters.selectNodeContents(element.firstChild!);
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = getComputedStyle(element).font;
        return (
          letters.getBoundingClientRect().bottom -
          pen.measureText('x').fontBoundingBoxDescent
        );
      });
      const [name, beside, next] = [title, filter, button].map((element) =>
        element.getBoundingClientRect(),
      );
      return {
        level: Math.abs(feet[0]! - feet[1]!) < 1.01,
        cut: title.scrollWidth > title.clientWidth,
        whole:
          filter.scrollWidth <= filter.clientWidth &&
          beside!.left >= name!.right &&
          beside!.right <= next!.left,
      };
    };
    const words = title.firstChild!;
    const before = words.textContent;
    const now = measure();
    words.textContent = long;
    const then = measure();
    words.textContent = before;
    return { now, then };
  }, long);
  assert.deepEqual(
    found,
    {
      now: { level: true, cut: false, whole: true },
      then: { level: true, cut: true, whole: true },
    },
    where,
  );
}

scenario(
  'what is in the strip along the top has one middle, whatever the list shows',
  async (world) => {
    const page = await world.open();
    await check(page, 'an account', ['list']);
    await filterBeside(page, 'an account');
    await page.click('button', /^Filtro/);
    await page.click('menuitemradio', /^Não lidas/);
    await filterBeside(page, 'a filter');
    await page.click('button', /^Filtro/);
    await page.click('menuitemradio', /^Tudo/);
    await chooseAccount(page, 'Todas as contas');
    await check(page, 'all the accounts', ['list']);
    await page.click('button', 'Mais opções');
    await page.click('menuitem', 'Mensagens favoritas');
    await page.see('Mensagens favoritas');
    await check(page, 'the starred messages', ['list']);
    await chooseAccount(page, world.stopped);
    await page.see('Estado');
    await check(page, 'an account without a runtime', []);
  },
);

scenario(
  'the chat goes to the edges of the window, and its head, its panel and the settings are in the strip',
  async (world) => {
    const page = await world.open();
    await page.resize(1280, 800);
    await openChat(page, 'Capitão Cenoura');
    await check(page, 'a chat', ['list', 'chat'], ['back', 'chat']);
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await check(page, 'its panel', ['list', 'panel'], ['panel']);
    await page.click('button', 'Fechar painel');
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await check(page, 'the settings', ['settings']);
  },
);

scenario(
  'an open photo and an open file have their buttons in the strip',
  async (world) => {
    const page = await world.open();
    const chat = 'Mostruário de Mensagens';
    const photo = await goTo(page, chat, 'Uma foto com');
    await page.click('button', 'Abrir a foto', photo);
    await page.find('dialog', 'Foto');
    await check(page, 'a photo', ['photo'], undefined, []);
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    const paper = await goTo(page, chat, 'celular ainda tem este');
    await page.click('button', /^Abrir antigo/, paper);
    await page.find('dialog', 'antigo.pdf');
    await check(page, 'a file', ['file'], undefined, []);
  },
);

scenario(
  'on macOS, a window with one account or none has the strip too',
  async (world) => {
    const page = await world.open({ alone: true });
    const [{ name }] = world.accounts;
    await check(page, 'the only account', ['list']);
    await filterBeside(page, 'the only account');
    await page.click('button', 'Configurações');
    await page.click('button', 'Contas');
    const settings = await page.find('dialog', 'Configurações');
    await page.click('button', new RegExp(`^${name}`), settings);
    await page.click('button', 'Remover conta');
    await page.click('button', 'Remover');
    await page.see('Nenhuma conta');
    await showButtons(page, true);
    for (const [width, height] of sizes) {
      await page.resize(width, height);
      assert.deepEqual(await underButtons(page), []);
      assert.deepEqual(await heldFast(page), []);
      assert.equal(
        await page.run(
          () => document.documentElement.scrollHeight - innerHeight,
        ),
        0,
        'the page itself does not scroll',
      );
    }
  },
);

scenario(
  'on macOS, one click on the bar of a chat opens its details, and neither a drag nor two clicks do',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 640);
    await showButtons(page, true);
    await openChat(page, 'Capitão Cenoura');
    /** Presses beside the search button, and lets go so far to the left. */
    const press = (far: number, clicks = 1) =>
      page.run(
        (far, clicks) => {
          const bar = document.querySelector('.conversation > header')!;
          const { right, top } = bar.getBoundingClientRect();
          const send = (type: string, x: number, buttons: number, detail = 1) =>
            bar.dispatchEvent(
              new MouseEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: x,
                clientY: top + 20,
                buttons,
                detail,
              }),
            );
          let kept = false;
          for (let click = 1; click <= clicks; click++) {
            kept = !send('mousedown', right - 80, 1, click);
            send('mousemove', right - 80 - far, 1);
            send('mouseup', right - 80 - far, 0, click);
            send('click', right - 80 - far, 0, click);
          }
          return kept;
        },
        far,
        clicks,
      );
    // Longer than a click waits for a second one, so an opened panel would be there.
    const nothingOpens = async () => {
      await page.run(() => {
        document.body.dataset.waited = 'no';
        setTimeout(() => (document.body.dataset.waited = 'yes'), 600);
      });
      await until('a while', () =>
        page.run(() => document.body.dataset.waited === 'yes'),
      );
      assert.deepEqual(await page.all('region', 'Dados do contato'), []);
    };
    assert.ok(await press(40), 'the bar takes the mouse');
    await nothingOpens();
    await press(0, 2);
    await nothingOpens();
    await press(0);
    await page.find('region', 'Dados do contato');
    await page.click('button', 'Fechar painel');

    // Without the buttons, as in full screen and on Linux, the page never takes it.
    await showButtons(page, false);
    assert.equal(await press(40), false);
    await page.find('region', 'Dados do contato');
  },
);
