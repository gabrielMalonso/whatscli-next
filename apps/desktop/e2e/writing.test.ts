import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  findChat,
  chooseAccount,
  draft,
  fits,
  inConversation,
  messageWith,
  newestOwn,
  openChat,
  position,
  scrollUp,
  search,
  seesMessage,
  staysAt,
  wordsOf,
} from './support/conversation.ts';
import type { Element } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario('a draft goes on from its end, without a click', async (world) => {
  const page = await world.open();
  const [first, second] = world.accounts;
  await openChat(page, 'Capitão Cenoura');
  await page.type('Guarde');
  await openChat(page, 'Clube do Balão');
  await page.type('Outra coisa');
  await openChat(page, 'Capitão Cenoura');
  await page.type(' o mapa');
  await until(
    'both parts',
    async () => (await draft(page)) === 'Guarde o mapa',
  );

  await chooseAccount(page, second.name);
  await openChat(page, 'Clube do Balão');
  assert.equal(await draft(page), '');
  await chooseAccount(page, first.name);
  await inConversation(page, 'Capitão Cenoura');
  await page.type(' azul');
  await until(
    'the third part',
    async () => (await draft(page)) === 'Guarde o mapa azul',
  );
});

scenario(
  'while a message is on its way the window asks before closing, and a late refusal leaves the search alone',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.order('refuse');
    const answer = account.holdAnswersTo('send');
    await page.type('Guarde o mapa');
    await page.press('Enter');
    await until('the send', () => account.actions.length === 1);

    await world.pressClose();
    // An alert has no name of its own, only its words.
    const notice = await page.find('alert', '');
    await page.see('Feche de novo para sair assim mesmo.', notice);
    const covered = await page.run(
      (notice, box) => {
        const [a, b] = [notice, box].map((element) =>
          (element as unknown as HTMLElement).getBoundingClientRect(),
        );
        return a!.bottom > b!.top && a!.right > b!.left && a!.left < b!.right;
      },
      notice as unknown,
      (await page.find('textbox', 'Mensagem')) as unknown,
    );
    assert.equal(covered, false, 'the notice is over the text box');

    // The person is already searching when the runtime says no.
    await search(page, 'capi');
    answer();
    await page.see('Não enviada:');
    await page.type('tao');
    await findChat(page, /^Capitão Cenoura/);
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'capitao',
    );
    assert.equal(await draft(page), 'Guarde o mapa');
    assert.equal(account.actions.length, 1);
  },
  { actions: ['send'] },
);

scenario(
  'what is typed after a click on the messages enters the box, but not with a menu or photo open',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await page.type('Guarde');
    const holds = (whole: string) =>
      until(`"${whole}"`, async () => (await draft(page)) === whole);
    // The keys are the menu's while it is open.
    await page.rightClick(await wordsOf(page, 'Invertida'));
    await page.find('menuitem', 'Responder');
    await page.type('x');
    await page.press('Escape');
    await page.gone('menuitem', 'Responder');
    assert.equal(await draft(page), 'Guarde');

    await page.clickOn(await wordsOf(page, 'Invertida'));
    // Already, not with the first key: that is too late for an accent.
    assert.equal(
      await page.run(() => document.activeElement?.tagName),
      'TEXTAREA',
    );
    // The keys that scroll are still for the messages.
    const top = () =>
      page.run(
        () =>
          document.querySelector('[role=region][aria-label="Mensagens"]')!
            .scrollTop,
      );
    const before = await top();
    await page.press('PageUp');
    await until('older messages', async () => (await top()) < before - 100);
    // Without accents: the driver loses them once the box had lost the keyboard.
    await page.type(' isto');
    await holds('Guarde isto');

    // And the photo's.
    const photo = 'Uma foto com';
    await search(page, photo);
    await page.click('option', new RegExp(photo));
    const row = await messageWith(page, photo);
    await seesMessage(page, photo);
    await page.click('button', 'Abrir a foto', row);
    await page.find('dialog', 'Foto');
    await page.type('x');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    assert.equal(await draft(page), 'Guarde isto');
    // Its button has the keyboard again.
    await page.type('k');
    await holds('Guarde istok');
  },
);

scenario(
  'a photo without words is answered with its thumbnail, and an older runtime that refuses is told',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Mostruário de Mensagens');
    // It was a forwarded one, which the runtime still tells.
    await page.see('Mensagem apagada');
    assert.equal(
      await page.run(() =>
        /Encaminhada\s*Mensagem apagada/.test(document.body.innerText),
      ),
      false,
    );
    // What the runtime does not tell comes from the quoted message.
    for (const [answer, told] of [
      ['Resposta a um áudio', /\d:\d\d Áudio/],
      ['Resposta a um PDF', /\.pdf/],
    ] as const) {
      const row = await messageWith(page, answer);
      assert.match(
        await page.run(
          (row) => (row as HTMLElement).querySelector('.quoted')!.textContent!,
          row as unknown,
        ),
        told,
      );
    }

    await search(page, 'Uma foto com');
    await page.click('option', /Uma foto com/);
    await seesMessage(page, 'Uma foto com');
    // The first of the two forwarded ones. On its mark: the right button of the driver, unlike
    // a mouse, also opens the photo.
    const photo = await page.run(
      (row) =>
        (row as HTMLElement).querySelector('.forwarded') as unknown as object,
      (await messageWith(page, 'Encaminhada')) as unknown,
    );
    await page.rightClick(photo as Element);
    await page.click('menuitem', 'Responder');
    const quoted = (within: string, text: string) =>
      page.run(
        (within, text) =>
          [...document.querySelectorAll<HTMLElement>(within)].some(
            (part) =>
              part.innerText.includes(text) &&
              part.querySelector('.quote img') &&
              part.querySelector('.quoted')!.textContent.includes('Foto'),
          ),
        within,
        text,
      );
    await until('the photo in the box', () => quoted('.composer', ''));

    await account.order('older');
    await page.type('que linda');
    await page.press('Enter');
    await page.see('é antigo e só cita texto');
    assert.equal(await draft(page), 'que linda');
    assert.ok(await quoted('.composer', ''));

    await account.order('normal');
    await page.press('Enter');
    await until('the answer in the messages', () =>
      quoted('[data-key]', 'que linda'),
    );
  },
  { actions: ['send'] },
);

scenario(
  'a message deleted while it is being answered shows so, and its answer does not leave',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.rightClick(await newestOwn(page));
    await page.click('menuitem', 'Responder');
    await page.type('guarde');
    await account.order('unsend');
    await until('the deletion in the box', () =>
      page.run(
        () =>
          document.querySelector('.composer .quoted')?.textContent ===
          'Mensagem apagada',
      ),
    );
    await page.press('Enter');
    await page.see('não pode mais ser citada');
    assert.equal(await draft(page), 'guarde');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the text stands over the buttons from the first letter, and nothing that is read or written moves',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.receive('Capitão', 'Quando sai?');
    await chooseAccount(page, 'Todas as contas');
    await openChat(page, 'Capitão Cenoura');
    /** Where the text begins in the box, and how high it is. All the buttons are below it. */
    const place = async () => {
      const { inside, below, ...text } = await page.run(() => {
        const [box, text, ...buttons] = [
          '.box',
          'textarea',
          '[aria-label="Anexar"]',
          '.answers',
          '.send',
        ].map((part) =>
          document.querySelector(`.composer ${part}`)!.getBoundingClientRect(),
        );
        return {
          inside: [text!, ...buttons].every(
            ({ top, bottom, left, right }) =>
              top >= box!.top &&
              bottom <= box!.bottom &&
              left >= box!.left &&
              right <= box!.right,
          ),
          below: buttons.every(({ top }) => top >= text!.bottom - 1),
          left: text!.left - box!.left,
          top: text!.top - box!.top,
          height: text!.height,
        };
      });
      assert.ok(inside, 'something is out of the box');
      assert.ok(below, 'a button is beside the text');
      return text;
    };
    const empty = await place();
    await scrollUp(page);
    const reading = (await position(page))!;
    let lines = empty;
    for (let letters = 0; letters < 160; letters += 8) {
      await page.type('aab aab ');
      const now = await place();
      assert.deepEqual([now.left, now.top], [empty.left, empty.top]);
      assert.ok(now.height >= lines.height);
      lines = now;
    }
    assert.ok(lines.height > empty.height);
    await staysAt(page, reading);
    // The caret is where it was: in the middle, the next letter stays there.
    await page.run(() => {
      document.querySelector('textarea')!.setSelectionRange(1, 1000);
    });
    await page.press('Delete');
    await until('one line again', async () =>
      isDeepStrictEqual(await place(), empty),
    );
    await page.type('b');
    // A click between the buttons is one on the text: the keys then are its own, and scroll nothing.
    const between = await page.run(() => {
      const [clip, account] = ['[aria-label="Anexar"]', '.answers'].map(
        (part) => document.querySelector(part)!.getBoundingClientRect(),
      );
      return {
        x: Math.round((clip!.right + account!.left) / 2),
        y: Math.round((clip!.top + clip!.bottom) / 2),
      };
    });
    const beside = await page.run(() => {
      const { left, top, height } = document
        .querySelector('.conversation .area')!
        .getBoundingClientRect();
      return { x: Math.round(left + 6), y: Math.round(top + height / 2) };
    });
    await page.press('ArrowLeft');
    // After a click on the messages, the keys scroll them.
    await page.clickAt(beside.x, beside.y);
    await page.clickAt(between.x, between.y);
    await page.press('End');
    await page.type('c');
    await until('the letter', async () => (await draft(page)) === 'abc');
    await page.press('Shift', 'Enter');
    await page.type('d');
    await until('two lines', async () => (await draft(page)) === 'abc\nd');
    await staysAt(page, reading);
    await page.resize(480, 700);
    const narrow = await place();
    assert.deepEqual([narrow.left, narrow.top], [empty.left, empty.top]);
    await fits(page);
  },
);
