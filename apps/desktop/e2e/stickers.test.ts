import assert from 'node:assert/strict';
import {
  chooseAccount,
  draft,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const cenoura = '12025550103@s.whatsapp.net';
const title = 'Figurinhas';

async function openPanel(page: Page) {
  await page.click('button', title);
  return page.find('dialog', title);
}
/** A sticker of the panel, once its picture is there: until then a click on it sends nothing. */
async function sticker(page: Page, name: string, panel: Element) {
  const cell = await page.find('button', `Enviar figurinha: ${name}`, panel);
  await until(`the picture of ${name}`, () =>
    page.run(
      (cell) => (cell as unknown as HTMLElement).ariaDisabled !== 'true',
      cell,
    ),
  );
  return cell;
}
/** Whether the text box has the keyboard. */
const writing = (page: Page) =>
  until('the keyboard in the text', () =>
    page.run(() => document.activeElement?.ariaLabel === 'Mensagem'),
  );

scenario(
  'a double click sends one sticker, as the answer, and what is written stays',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Conseguiu?');
    await seesLast(page, 'Conseguiu?');
    await page.type('Já volto');
    await page.rightClick(await wordsOf(page, 'Conseguiu?'));
    await page.click('menuitem', 'Responder');

    // To look sends nothing, nor does Esc.
    let panel = await openPanel(page);
    await page.find('button', 'Enviar figurinha: Boa!', panel);
    await page.press('Escape');
    await page.gone('dialog', title);
    await writing(page);
    assert.equal(account.actions.length, 0);

    panel = await openPanel(page);
    const cell = await sticker(page, 'Boa!', panel);
    await page.hover(cell);
    const [x, y] = await page.run((cell) => {
      const { left, top, width, height } = (
        cell as unknown as HTMLElement
      ).getBoundingClientRect();
      return [left + width / 2, top + height / 2] as const;
    }, cell);
    await page.clickAt(x, y, 2);
    await page.gone('dialog', title);
    await writing(page);
    await until('the sticker', () => account.actions.length > 0);
    await until('its message', () =>
      page.run(
        () =>
          !!document.querySelector(
            '.entry:last-child .sticker-in .sticker img',
          ),
      ),
    );
    assert.equal(await draft(page), 'Já volto');
    // The second click was for nothing: no message is being answered.
    await page.gone('button', 'Cancelar a resposta');
    assert.equal(account.actions.length, 1);
    const [sent] = account.actions;
    assert.deepEqual(
      [sent!.command, sent!.jid, (sent!.quote as { fromMe: boolean }).fromMe],
      ['send-sticker', cenoura, false],
    );
    assert.match(String(sent!.sticker), /^[0-9a-f]{64}$/);
    // What is written goes by itself, and no longer answers.
    await page.press('Enter');
    await until('the text', () => account.actions.length > 1);
    assert.deepEqual(
      [account.actions[1]!.text, account.actions[1]!.quote],
      ['Já volto', undefined],
    );
  },
  { actions: ['send-sticker', 'send'] },
);

scenario(
  'the keyboard chooses a sticker, and each account has its own',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await page.type('Um rascunho');
    await page.press('Tab');
    await until('the button', () =>
      page.run(() => document.activeElement?.ariaLabel === 'Figurinhas'),
    );
    // Held, the key that opens it sends nothing, nor what is written.
    const letGo = await page.hold('Enter');
    const panel = await page.find('dialog', title);
    await page.find('button', 'Enviar figurinha: Boa!', panel);
    await letGo();
    assert.equal(account.actions.length, 0);

    const at = (name: string) =>
      until(name, () =>
        page.run((name) => document.activeElement?.ariaLabel === name, name),
      );
    await page.press('ArrowDown');
    await at('Enviar figurinha: Coração sorrindo');
    await page.press('ArrowUp');
    await at('Favoritas');
    await page.press('ArrowRight');
    await at('Recentes');
    await page.press('ArrowDown');
    await at('Enviar figurinha: Foguete');
    await page.press('ArrowRight');
    await at('Enviar figurinha: Boa!');
    await sticker(page, 'Boa!', panel);
    await page.press('Enter');
    await page.gone('dialog', title);
    await writing(page);
    await until('the sticker', () => account.actions.length > 0);
    assert.equal(account.actions[0]!.command, 'send-sticker');
    assert.equal(await draft(page), 'Um rascunho');

    // The other account did not read its favorites yet, and does not say that there are none.
    await chooseAccount(page, other.name);
    await openChat(page, 'Capitão Cenoura');
    const second = await openPanel(page);
    await page.see('As que você enviar ficam aqui', second);
    await page.click('tab', 'Favoritas', second);
    await until('the places of the ones to come', () =>
      page.run(() => !!document.querySelector('.stickers .waiting')),
    );
    await other.order('stickers none');
    await page.see('Nenhuma favorita', second);
    await page.press('Escape');

    // An older runtime says what to do, and sends nothing.
    await other.order('older');
    await page.see(
      'Atualize o runtime desta conta para usar figurinhas',
      await openPanel(page),
    );
    assert.equal(other.actions.length, 0);
  },
  { actions: ['send-sticker'] },
);

scenario(
  'without proof that it left, a sticker stays there and never goes again',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.order('uncertain');
    const panel = await openPanel(page);
    await page.clickOn(await sticker(page, 'Peixe', panel));
    await page.see('Não confirmada.');
    assert.equal(account.actions.length, 1);
    await account.order('refuse');
    await page.clickOn(await sticker(page, 'Peixe', await openPanel(page)));
    await page.see('Não enviada:');
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await until('another one', () => account.actions.length === 3);
    assert.equal(
      new Set(account.actions.map(({ key }) => key)).size,
      account.actions.length,
    );
  },
  { actions: ['send-sticker'] },
);

scenario(
  'a sticker goes on from the panel, and never blinks, once the runtime lists it',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Capitão Cenoura');
    const cell = await sticker(page, 'Boa!', await openPanel(page));
    await page.run((cell) => {
      const { dataset, style } = document.documentElement;
      // So slow that it is listed on the way.
      style.setProperty('--time-photo', '60s');
      // On a slow machine it would be listed before the first frame, and nothing would move.
      const real = window.fetch;
      const moving = new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      window.fetch = (...asked) => moving.then(() => real(...asked));
      (cell as unknown as HTMLElement).click();
      const look = () => {
        const last = document.querySelector<HTMLElement>('.entry:last-child')!;
        const seen = [
          ...last.querySelectorAll<HTMLImageElement>('.sticker img'),
        ].filter((img) => img.complete && img.getClientRects().length);
        const [move] = seen[0]?.getAnimations() ?? [];
        if (seen.length !== 1 || move?.playState !== 'running')
          dataset.blinked = last.innerHTML;
        // Its own picture, once the one of the panel left.
        if (
          !last.dataset.key!.startsWith('whatscli-desktop-') &&
          last.querySelectorAll('.sticker img').length === 1 &&
          (dataset.frames = `${Number(dataset.frames ?? 0) + 1}`) === '30'
        )
          return;
        requestAnimationFrame(look);
      };
      // After the frame that starts it.
      requestAnimationFrame(() => requestAnimationFrame(look));
    }, cell);
    await until('the listed one on its way', () =>
      page.run(() => document.documentElement.dataset.frames === '30'),
    );
    assert.equal(
      await page.run(() => document.documentElement.dataset.blinked ?? null),
      null,
    );
  },
  { actions: ['send-sticker'] },
);

const add = 'Adicionar figurinha às favoritas';
const takeOut = 'Tirar figurinha das favoritas';

scenario(
  'the heart of a message lights with the click, and goes back without proof',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Mostruário de Mensagens');
    const letGo = account.holdAnswersTo('favorite-sticker');
    // Two messages have this sticker, and one heart is for both.
    const [heart] = await until('both hearts', async () => {
      const all = await page.all('button', add);
      return all.length === 2 && all;
    });
    /** Those that the account likes already are other stickers, further down. */
    const others = (await page.all('button', takeOut)).length;
    // So slow that the answer comes on the way.
    await page.run(() =>
      document.documentElement.style.setProperty('--time-heart', '60s'),
    );
    await page.clickOn(heart!);
    await until(
      'both, before the answer',
      async () => (await page.all('button', takeOut)).length === others + 2,
    );
    letGo();
    const panel = await openPanel(page);
    await page.click('tab', 'Favoritas', panel);
    await until('it, before the others', () =>
      page.run(
        () =>
          document.querySelector<HTMLElement>('.stickers .cell')?.ariaLabel ===
          'Enviar figurinha 1',
      ),
    );
    await page.press('Escape');
    // Only the one that was pressed, and to its end.
    assert.equal(
      await page.run(() => document.querySelectorAll('.heart.lights').length),
      1,
    );
    const [asked] = account.actions;
    assert.deepEqual(
      [asked!.command, asked!.value, asked!.sticker],
      ['favorite-sticker', true, undefined],
    );
    assert.ok(asked!.jid && asked!.target);

    await account.order('uncertain');
    const [on] = await page.all('button', takeOut);
    await page.rightClick(on!);
    await page.click('menuitem', takeOut);
    await page.see('Sem confirmação ao tirar figurinha das favoritas.');
    assert.equal((await page.all('button', takeOut)).length, others + 2);
    assert.equal(account.actions.length, 2);

    // Nobody read the favorites of the other account yet: the app asks once.
    await chooseAccount(page, other.name);
    await openChat(page, 'Mostruário de Mensagens');
    await page.find('button', add);
    const lists = other.commands.filter(
      ({ command }) => command === 'stickers',
    );
    assert.equal(lists.length, 1);
  },
  { actions: ['favorite-sticker'] },
);

scenario(
  'in the panel a heart sends nothing, and one taken out keeps its place',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const panel = await openPanel(page);
    const names = () =>
      page.run(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>('.stickers .cell'),
          (cell) => cell.ariaLabel,
        ),
      );
    const before = await until('the favorites', async () => {
      const all = await names();
      return all.length > 5 && all;
    });
    const out = 'Tirar Foguete das favoritas';
    const back = 'Adicionar Foguete às favoritas';
    await page.click('button', out, panel);
    await page.find('button', back, panel);
    await until('the request', () => account.actions.length === 1);
    // What the runtime lists by now does not move the others under the mouse.
    await account.order('stickers phone');
    await until('the new one, at the end', async () => {
      const now = await names();
      return now.length === before.length + 1 && now;
    }).then((now) => assert.deepEqual(now.slice(0, -1), before));
    await page.click('tab', 'Recentes', panel);
    await page.find('button', back, panel);
    await page.click('tab', 'Favoritas', panel);
    await until('it, out of the list', async () => {
      const now = await names();
      return now.length === before.length && now[0] === 'Enviar figurinha 1';
    });
    // The runtime lists it a moment after WhatsApp took it, and its heart stays lit.
    await page.run(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      const look = () => {
        for (const { ariaLabel } of document.querySelectorAll('.stickers *'))
          if (/^(Tirar|Adicionar) Foguete/.test(ariaLabel ?? ''))
            if (ariaLabel !== seen.at(-1)) seen.push(ariaLabel!);
        requestAnimationFrame(look);
      };
      look();
    });
    const asked = account.commands.filter(
      ({ list }) => list === 'favorites',
    ).length;
    await page.click('button', 'Desfazer');
    await until('it, back', () => account.actions.length === 2);
    await until('it, in the first place', async () =>
      (await names())[0]!.endsWith('Foguete'),
    );
    await until('the runtime, that lists it', async () => {
      const lists = account.commands.filter(({ list }) => list === 'favorites');
      return lists.length > asked + 2;
    });
    // `look` sees it with the next frame, which comes late on a slow machine.
    await page.drawn();
    assert.deepEqual(
      await page.run(() => (window as unknown as { seen: string[] }).seen),
      [out],
    );

    // The keyboard: one sticker, its heart, and around.
    await page.press('ArrowDown');
    await page.press('ArrowRight');
    await page.press('Tab');
    await page.press('Enter');
    await until('the third request', () => account.actions.length === 3);
    await page.press('Tab');
    await until('the list', () =>
      page.run(() => document.activeElement?.role === 'tab'),
    );
    await page.find('dialog', title);
    assert.deepEqual(
      account.actions.map(({ command, value }) => [command, value]),
      [false, true, false].map((value) => ['favorite-sticker', value]),
    );
    assert.equal(new Set(account.actions.map(({ key }) => key)).size, 3);
  },
  { actions: ['favorite-sticker'] },
);
