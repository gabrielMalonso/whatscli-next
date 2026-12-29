import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  findChat,
  chooseAccount,
  draft,
  inConversation,
  lastRow,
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
import { choose } from './support/files.ts';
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
  'two clicks beside a message answer that one, and leave the draft and the place alone',
  async (world) => {
    const page = await world.open();
    // Wider than the rows: the line goes on to both edges.
    await page.resize(1600, 800);
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await scrollUp(page);
    await page.type('guarde');
    const reading = (await position(page))!;
    /** A message on screen, of the account or of somebody else, and a place beside it. */
    const line = (own: boolean) =>
      page.run((own) => {
        const area = document.querySelector('.conversation .area')!;
        const { left, top, right, bottom } = area.getBoundingClientRect();
        const bubble = [
          ...area.querySelectorAll<HTMLElement>(
            own ? '.own > .bubble' : '.other > .bubble:has(.text)',
          ),
        ].find((bubble) => {
          const place = bubble.getBoundingClientRect();
          return place.top > top && place.bottom < bottom - 80;
        })!;
        const place = bubble.getBoundingClientRect();
        const words = bubble.querySelector('.text')?.getClientRects()[0];
        return {
          key: bubble.closest<HTMLElement>('.entry')!.dataset.key!,
          words: words && {
            x: Math.round(words.left + 6),
            y: Math.round(words.top + words.height / 2),
          },
          x: Math.round(own ? left + 12 : right - 24),
          y: Math.round(place.top + place.height / 2),
        };
      }, own);
    // On its words, they are selected.
    const { words } = await line(false);
    await page.clickAt(words!.x, words!.y, 2);
    const selected = () => page.run(() => getSelection()!.toString().trim());
    assert.notEqual(await selected(), '');
    assert.deepEqual(await page.all('group', /^Respondendo a/), []);
    for (const own of [false, true]) {
      const { x, y } = await line(own);
      await page.clickAt(x, y, 2);
      await page.find('group', own ? /a Você$/ : /^Respondendo a (?!Você)/);
      assert.equal(await selected(), '');
      await staysAt(page, reading);
    }
    await page.type(' o mapa');
    assert.equal(await draft(page), 'guarde o mapa');
    const { key } = await line(true);
    await page.press('Enter');
    await until('the answer to leave', () => account.actions.length === 1);
    const { quote, text } = account.actions[0] as unknown as {
      quote: { id: string };
      text: string;
    };
    assert.equal(text, 'guarde o mapa');
    assert.ok(key.endsWith(` ${quote.id}`), `${quote.id} is not of ${key}`);
  },
  { actions: ['send'] },
);

scenario(
  'a text that grows moves nothing that is read, and a click between its buttons is one on it',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.receive('Capitão', 'Quando sai?');
    await chooseAccount(page, 'Todas as contas');
    await openChat(page, 'Capitão Cenoura');
    await scrollUp(page);
    const reading = (await position(page))!;
    const height = () =>
      page.run(() => document.querySelector('textarea')!.offsetHeight);
    const line = await height();
    await page.type('aab aab '.repeat(20));
    await until('more lines', async () => (await height()) > line);
    await staysAt(page, reading);
    // The caret is where it was: in the middle, the next letter stays there.
    await page.run(() => {
      document.querySelector('textarea')!.setSelectionRange(1, 1000);
    });
    await page.press('Delete');
    await until('one line again', async () => (await height()) === line);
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
  },
);

scenario(
  'when Enter breaks the line only Ctrl+Enter sends, and a face that was undone leaves as it was typed',
  async (world) => {
    writeFileSync(
      world.preferences,
      '{ "enterSends": false, "photoQuality": "high" }',
      { mode: 0o600 },
    );
    const page = await world.open();
    const [account] = world.accounts;
    const holds = (whole: string) =>
      until(`"${whole}"`, async () => (await draft(page)) === whole);
    const texts = () =>
      account.actions.map(({ text, caption }) => text ?? caption);
    await openChat(page, 'Capitão Cenoura');
    await page.type('oi :) ');
    await holds('oi 🙂 ');
    await page.press('Control', 'z');
    await holds('oi :) ');
    // What comes next goes after it, and does not change it again.
    await page.type('vem');
    await page.press('Enter');
    // An Enter that takes a suggestion is the same as ever.
    await page.type(':cora');
    await page.find('option', /^Coração/);
    await page.press('Enter');
    await until('the emoji', async () =>
      /^oi :\) vem\n[^:\n]+$/.test(await draft(page)),
    );
    assert.equal(account.actions.length, 0);
    await page.press('Control', 'a');
    await page.type('as cinco ;)');
    await page.press('Control', 'Enter');
    await page.press('Control', 'Enter');
    await until('the message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.text.includes('as cinco') && row.tick === 'Entregue';
    });
    assert.deepEqual(texts(), ['as cinco 😉']);

    // A caption and an edit take the same keys.
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png'], 5000);
    await page.find('button', 'Ver ilha.png');
    await page.click('textbox', 'Mensagem');
    await page.type('A');
    await page.press('Enter');
    await page.type('ilha');
    await holds('A\nilha');
    assert.deepEqual(texts(), ['as cinco 😉']);
    await page.press('Control', 'Enter');
    await until('the photo to leave', () => texts().length === 2);
    const photo = account.actions.at(-1)!;
    assert.deepEqual(
      [photo.caption, photo.width, photo.height],
      ['A\nilha', 4096, 2048],
    );
    await page.rightClick(await wordsOf(page, 'as cinco'));
    await page.click('menuitem', 'Editar');
    await page.find('dialog', 'Editar mensagem');
    await page.press('Enter');
    await page.type('em ponto');
    await page.press('Control', 'Enter');
    await page.gone('dialog', 'Editar mensagem');
    await until('the edit', () => texts().length === 3);
    assert.equal(texts()[2], 'as cinco 😉\nem ponto');
  },
  { actions: ['send', 'send-media', 'edit'] },
);
