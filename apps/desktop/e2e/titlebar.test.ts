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
 * What is written or can be clicked where the buttons of the window are: 80 by 40 px of the screen,
 * whatever the zoom is.
 */
const underButtons = (page: Page, zoom = 1): Promise<string[]> =>
  page.run((zoom) => {
    const [width, height] = [80 / zoom, 40 / zoom];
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
    assert.equal(await firstTop(), system + 40);

    // The system draws them in the same size with any zoom, which the Rust side also says.
    for (const [key, zoom] of [
      ['-', 0.9],
      ['-', 0.8],
      ['0', 1],
    ] as const) {
      await page.press('Control', key);
      await page.run((zoom) => {
        document.documentElement.style.setProperty('--zoom', `${zoom}`);
      }, zoom);
      await until('the zoom', () =>
        page.run((wide) => innerWidth === wide, Math.floor(960 / zoom)),
      );
      assert.deepEqual(await underButtons(page, zoom), [], `zoom ${zoom}`);
    }

    // More accounts than fit scroll below the buttons, not under them.
    await page.resize(480, 320);
    await page.run(() => {
      const bar = document.querySelector('.accounts')!;
      bar.scrollTop = bar.scrollHeight;
    });
    assert.ok((await firstTop()) < system + 40, 'the bar scrolls');
    assert.equal(
      await page.run(
        () => document.querySelector('.accounts')!.getBoundingClientRect().top,
      ),
      40,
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
