import assert from 'node:assert/strict';
import {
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
    await page.find('option', /^Capitão Cenoura/);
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
  'the text box has the keyboard again after the question about the key of Groq',
  async (world) => {
    const page = await world.open();
    await openChat(page, 'Mostruário de Mensagens');
    await page.rightClick(await page.find('button', 'Tocar'));
    await page.click('menuitem', 'Chave do Groq');
    await page.find('dialog', 'Transcrever com o Groq');
    await page.press('Escape');
    await page.gone('dialog', 'Transcrever com o Groq');
    // Not what is typed: a letter would go to the box from the messages too.
    await until('the box', () =>
      page.run(() => document.activeElement?.tagName === 'TEXTAREA'),
    );
  },
);

scenario(
  'the box has one line until the text needs more, and nothing that is read or written moves',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.receive('Capitão', 'Quando sai?');
    await chooseAccount(page, 'Todas as contas');
    await openChat(page, 'Capitão Cenoura');
    /** Whether the text is over the buttons, and all of them inside the box. */
    const shape = () =>
      page.run(() => {
        const box = document.querySelector('.composer .box')!;
        const edge = box.getBoundingClientRect();
        const parts = [
          'textarea',
          '[aria-label="Anexar"]',
          '.answers',
          '.send',
        ].map((part) => box.querySelector(part)!.getBoundingClientRect());
        for (const { top, bottom, left, right } of parts)
          if (
            top < edge.top ||
            bottom > edge.bottom ||
            left < edge.left ||
            right > edge.right
          )
            return 'out of the box';
        const [text, ...others] = parts;
        return others.every(({ top }) => top >= text!.bottom - 1)
          ? 'over'
          : others.every(
                ({ top, bottom }) =>
                  Math.abs(top + bottom - text!.top - text!.bottom) <= 2,
              )
            ? 'beside'
            : 'mixed';
      });
    const becomes = (wanted: string) =>
      until(`the text ${wanted} the buttons`, async () => {
        return (await shape()) === wanted;
      });
    await becomes('beside');
    await scrollUp(page);
    const reading = (await position(page))!;
    // Whatever its width, the text has all the buttons beside it or all of them below.
    const shapes: string[] = [];
    for (let letters = 0; letters < 160; letters += 4) {
      await page.type('aab ');
      shapes.push(await shape());
    }
    const first = shapes.indexOf('over');
    assert.ok(first > 0);
    assert.deepEqual(new Set(shapes.slice(0, first)), new Set(['beside']));
    assert.deepEqual(new Set(shapes.slice(first)), new Set(['over']));
    await staysAt(page, reading);
    // The caret is where it was: in the middle, the next letter stays there.
    await page.run(() => {
      document.querySelector('textarea')!.setSelectionRange(1, 1000);
    });
    await page.press('Delete');
    await becomes('beside');
    await page.type('b');
    await page.press('Shift', 'Enter');
    await becomes('over');
    await page.type('c');
    await until('two lines', async () => (await draft(page)) === 'ab\nc');
    await staysAt(page, reading);
    await page.resize(480, 700);
    await becomes('over');
    await fits(page);
  },
);
