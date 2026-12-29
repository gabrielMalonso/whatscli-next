import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  findChat,
  inConversation,
  draft,
  lastRow,
  newestOwn,
  openChat,
  seesLast,
  wordsOf,
  filter,
} from './support/conversation.ts';
import type { Element } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'a reaction leaves once, for the message of its menu',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    const bubble = await page.run(
      () =>
        [...document.querySelectorAll('[data-key] .bubble')].at(
          -1,
        ) as unknown as Element,
    );
    await page.rightClick(bubble);
    // What comes meanwhile does not take the place of the message.
    await account.receive('Capitão', 'Esqueça');
    await seesLast(page, 'Esqueça');
    assert.deepEqual(account.actions, []);
    await page.click('menuitemradio', 'Reagir com 👍');
    await until('the reaction in its bubble, no longer on its way', () =>
      page.run(
        (bubble) =>
          (bubble as unknown as HTMLElement).querySelector(
            '[aria-label="Reações"]',
          )?.textContent === '👍' &&
          !document.querySelector('[aria-label="Reação a caminho"]'),
        bubble,
      ),
    );
    assert.deepEqual(
      account.actions.map(({ command, jid, emoji }) => [command, jid, emoji]),
      [['react', '12025550103@s.whatsapp.net', '👍']],
    );
    assert.deepEqual(other.actions, []);
  },
  { actions: ['react'] },
);

scenario(
  'a menu that moves takes no key or click, and leaves nothing behind',
  async (world) => {
    writeFileSync(world.preferences, '{ "pace": "loose" }', { mode: 0o600 });
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    // The lowest one: its menu has to fit in the window with its whole size.
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.find('menuitem', 'Responder');
    await until('the menu to be still, inside the window', () =>
      page.run(() => {
        const menu = document.querySelector('.menu')!;
        const { bottom, right } = menu.getBoundingClientRect();
        return (
          menu.getAnimations().length === 0 &&
          bottom <= innerHeight &&
          right <= innerWidth
        );
      }),
    );
    // In one turn of the page, before any frame of the menu that leaves.
    const [open, pictures] = await page.run(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      return new Promise<[number, (boolean | null)[]]>((done) => {
        setTimeout(() =>
          done([
            document.querySelectorAll('.menu').length,
            [...document.querySelectorAll<HTMLElement>('.leaving')].map(
              ({ inert, role }) => inert && role === null,
            ),
          ]),
        );
      });
    });
    assert.equal(open, 0);
    assert.deepEqual(pictures, [true]);
    await page.type('oi');
    assert.equal(await draft(page), 'oi');
    await until('the picture to go', () =>
      page.run(() => !document.querySelector('.leaving')),
    );
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the button that opens a menu closes it, and that of another chat opens its own',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    await openChat(page, 'Capitão Cenoura');
    /** The arrow at the end of a row, which shows under the mouse. */
    const arrow = async (name: RegExp) => {
      const row = await findChat(page, name);
      await page.hover(row);
      return page.run(
        (row) =>
          (row as unknown as HTMLElement).querySelector(
            '[title="Abrir menu da conversa"]',
          ) as unknown as Element,
        row,
      );
    };
    const isOpen = (button: Element) =>
      page.run(
        (button) => (button as unknown as HTMLElement).ariaExpanded === 'true',
        button,
      );
    const isClosed = async (button: Element) => {
      // One that opened again would be there by now.
      await page.drawn();
      assert.deepEqual(await page.all('menuitem', /./), []);
      assert.equal(await isOpen(button), false);
    };
    const mine = await arrow(/^Dona Marmota/);
    const others = [
      mine,
      await page.find('button', 'Mais opções'),
      await page.find('button', 'Anexar'),
    ];
    for (const button of others) {
      await page.clickOn(button);
      await page.find('menuitem', /./);
      assert.ok(await isOpen(button));
      // In a row, it is still there without the mouse.
      await page.hover(await page.find('menuitem', /./));
      await page.clickOn(button);
      await isClosed(button);
    }

    await page.clickOn(await arrow(/^Dona Marmota/));
    await page.find('menuitem', /./);
    const other = await arrow(/^Astronauta Pipoca/);
    await page.clickOn(other);
    await page.find('menuitem', /./);
    assert.deepEqual([await isOpen(mine), await isOpen(other)], [false, true]);
    await page.clickOn(other);
    await isClosed(other);

    // The menu of a message is higher than the room over or under a button in the middle.
    await page.resize(960, 500);
    const middle = await until('the arrow of a message in the middle', () =>
      page.run(
        () =>
          [...document.querySelectorAll('.more')].find((button) => {
            const { top } = button.getBoundingClientRect();
            return top > 230 && top < 270;
          }) as unknown as Element | undefined,
      ),
    );
    await page.hover(middle);
    await page.clickOn(middle);
    await page.find('menuitem', 'Responder');
    await page.clickOn(middle);
    await isClosed(middle);
    await page.resize(960, 900);

    // With the keyboard, which Esc gives back to the button.
    const [, options] = others as [Element, Element];
    await page.run(
      (button) => (button as unknown as HTMLElement).focus(),
      options,
    );
    for (const key of ['Enter', 'Escape'] as const) {
      await page.press('Enter');
      await page.find('menuitem', /./);
      await page.press(key);
      await isClosed(options);
      assert.ok(
        await page.run(
          (button) => document.activeElement === (button as unknown),
          options,
        ),
      );
    }
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);

scenario(
  'a click on a reaction says who reacted, and takes only the own one off',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    // The newest message with reactions.
    const reactions = await page.run(
      () =>
        [...document.querySelectorAll('.reactions')].at(
          -1,
        ) as unknown as Element,
    );
    await page.click('button', /./, reactions);
    const who = await page.find('dialog', 'Quem reagiu');
    await page.see('4 reações', who);
    const lines = () =>
      page.run(
        (box) =>
          [...(box as unknown as HTMLElement).querySelectorAll('li')].map(
            (line) => line.querySelector('bdi')!.textContent,
          ),
        who,
      );
    await until(
      'the names',
      async () =>
        (await lines()).join() ===
        'Você,Baronesa Abacate,~Pipa Vermelha,Contato sem nome',
    );
    // Neither a click on another line nor the right button leaves the box.
    const other = await page.run(
      (box) =>
        (box as unknown as HTMLElement).querySelectorAll(
          'bdi',
        )[1] as unknown as Element,
      who,
    );
    await page.clickOn(other);
    await page.rightClick(other);
    assert.deepEqual(await page.all('menuitem', /./), []);
    await page.type('oi');
    await page.press('Escape');
    await page.gone('dialog', 'Quem reagiu');
    assert.deepEqual(account.actions, []);
    assert.equal(await draft(page), '');

    await page.click('button', /./, reactions);
    await page.click('button', /Clique para remover/);
    await page.gone('dialog', 'Quem reagiu');
    await until('one less', () =>
      page.run(
        (box) => (box as unknown as HTMLElement).textContent === '👍 2❤️',
        reactions,
      ),
    );
    await page.click('button', /./, reactions);
    await page.see('3 reações');
    await page.gone('button', /Clique para remover/);
    assert.deepEqual(
      account.actions.map(({ command, remove }) => [command, remove]),
      [['react', true]],
    );
  },
  { actions: ['react'] },
);

scenario(
  'a chat is not marked read when something arrives with its menu open',
  async (world) => {
    const page = await world.open();
    // Tall enough for the chat without scrolling: what arrives takes it to the top of the list.
    await page.resize(960, 900);
    const [account] = world.accounts;
    const openMenu = async () =>
      page.rightClick(await findChat(page, /^Dona Marmota/));
    await openMenu();
    await page.find('menuitem', 'Marcar como lida');
    // The menu alone opens no chat, which would read it.
    assert.deepEqual(await page.all('region', 'Dona Marmota'), []);
    await account.receive('Dona', 'Espere');
    await page.see('Espere');
    await page.click('menuitem', 'Marcar como lida');
    await page.see('“Dona Marmota” como lida: chegou mensagem nova.');

    // With the message on screen, the person can.
    await openMenu();
    await page.click('menuitem', 'Marcar como lida');
    await page.see('Conversa marcada como lida');
    // The menu from before the message asked for nothing.
    assert.equal(account.actions.length, 1);
    assert.match(String(account.actions[0]!.ifLatestIncoming), /nova/);
  },
  { actions: ['mark-read'] },
);

scenario(
  'the buttons of a row stand in place of its time, and do what its menu does',
  async (world) => {
    const [account] = world.accounts;
    // The newest: once read, it stays far from the notice at the foot of the list.
    await account.receive('Dona', 'Chegou?');
    const page = await world.open();
    await page.resize(960, 900);
    const row = () => findChat(page, /^Dona Marmota/);
    /** What stands at the end of the first line of the row. */
    const button = async (label: string) => {
      await page.hover(await row());
      return until(`the button ${label}`, async () =>
        page.run(
          (row, label) =>
            [
              ...(row as unknown as HTMLElement).querySelectorAll('button'),
            ].find(
              (button) => button.title === label && button.checkVisibility(),
            ) as unknown as Element | null,
          await row(),
          label,
        ),
      );
    };
    const wide = async () =>
      page.run(
        (row) =>
          (row as unknown as HTMLElement).querySelector('.preview')!
            .clientWidth,
        await row(),
      );
    const before = await wide();
    // With the right button too, it is only the menu that opens.
    await page.rightClick(await button('Marcar como lida'));
    await page.find('menuitem', 'Arquivar');
    await page.press('Escape');
    await page.gone('menuitem', 'Arquivar');
    assert.deepEqual(account.actions, []);
    const read = await button('Marcar como lida');
    assert.equal(await wide(), before, 'the second line gets no shorter');
    // The name of the row, for a screen reader, keeps the time.
    await findChat(page, /^Dona Marmota \d\d:\d\d /);
    await page.clickOn(read);
    await page.see('Conversa marcada como lida');
    assert.deepEqual(await page.all('region', 'Dona Marmota'), []);
    await button('Marcar como não lida');
    await page.click('button', 'Desfazer');
    await page.see('Conversa marcada como não lida');

    // The same with the keyboard, which stays in the list when the chat leaves it.
    await filter(page, 'Tudo');
    // They are there for a Tab that comes before the first frame.
    const shown = await page.run(() => {
      const chats = document.querySelector<HTMLElement>('#chats')!;
      chats.focus();
      chats.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      return new Promise<string>((done) => {
        setTimeout(() => {
          const acts = document.querySelector('.reached > .acts')!;
          done(getComputedStyle(acts).visibility);
        });
      });
    });
    assert.equal(shown, 'visible');
    await until('the arrows on the chat', async () => {
      const isThere = await page.run(() =>
        /^Dona Marmota/.test(
          document.querySelector('.row.active .title')?.textContent ?? '',
        ),
      );
      if (!isThere) await page.press('ArrowDown');
      return isThere;
    });
    // After "Adiar" and "Marcar como lida".
    for (let count = 0; count < 3; count++) await page.press('Tab');
    await page.press('Enter');
    await page.see('Conversa arquivada');
    await page.gone('option', /^Dona Marmota/);
    assert.equal(await page.run(() => document.activeElement!.id), 'chats');
    await filter(page, 'Arquivadas');
    await page.clickOn(await button('Desarquivar'));
    await page.see('Conversa desarquivada');

    // The last row, which was not drawn yet, comes whole to the screen.
    await filter(page, 'Tudo');
    await findChat(page, /^Dona Marmota/);
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    // It stays there also when the rows change of height before the list hears of its scroll.
    await page.run(() =>
      addEventListener(
        'scroll',
        (event) => event.stopImmediatePropagation(),
        true,
      ),
    );
    await page.press('End');
    await page.run(() => document.documentElement.classList.add('compact'));
    await until('the last row', () =>
      page.run(() => {
        const box = document.querySelector('#chats')!.getBoundingClientRect();
        const active = document.querySelector('.row.active');
        if (!active || active.closest('.block')?.nextElementSibling)
          return false;
        const { top, bottom } = active.getBoundingClientRect();
        return top >= box.top - 1 && bottom <= box.bottom + 1;
      }),
    );
    assert.deepEqual(
      account.actions.map(({ command, value }) => [command, value]),
      [
        ['mark-read', true],
        ['mark-read', false],
        ['archive', true],
        ['archive', false],
      ],
    );
  },
  { actions: ['mark-read', 'archive'] },
);

scenario(
  'a message is deleted only after the question, for everyone or for the account',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Não era para você');
    await seesLast(page, 'Não era para você');
    await page.click('textbox', 'Mensagem');
    await page.type('Mandei errado');
    await page.press('Enter');
    await seesLast(page, 'Mandei errado');
    await until('the message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.tick === 'Entregue';
    });
    const ask = async (text: string) => {
      await page.rightClick(await wordsOf(page, text));
      await page.click('menuitem', 'Apagar');
      await page.see('Deseja apagar a mensagem?');
    };
    const deletions = () =>
      account.actions
        .filter(({ command }) => command === 'delete')
        .map((command) => [command.jid, command.for]);

    // Enter answers the question, and its answer is to do nothing.
    await ask('Mandei errado');
    await page.press('Enter');
    await page.gone('button', 'Cancelar');
    const release = account.holdAnswersTo('delete');
    await ask('Mandei errado');
    await page.click('button', 'Apagar para todos');
    await page.see('Apagando…');
    release();
    await seesLast(page, 'Mensagem apagada');
    // Neither in the chat nor in the list has it ticks.
    assert.ok(!(await lastRow(page))!.tick);
    await findChat(page, /^Capitão Cenoura \d\d:\d\d Mensagem apagada/);
    const chat = '12025550103@s.whatsapp.net';
    assert.deepEqual(deletions(), [[chat, 'everyone']]);

    // What another person wrote goes only from here, and leaves no trace.
    await ask('Não era para você');
    assert.deepEqual(await page.all('button', 'Apagar para todos'), []);
    await page.click('button', 'Apagar para mim');
    const hers = await page.find('region', 'Mensagens');
    await until(
      'the message to go',
      async () => !(await page.sees('Não era para você', hers)),
    );
    assert.deepEqual(deletions(), [
      [chat, 'everyone'],
      [chat, 'me'],
    ]);

    // Several chosen in the bar go together, after one question.
    await account.receive('Capitão', 'Primeira das duas');
    await account.receive('Capitão', 'Segunda das duas');
    await seesLast(page, 'Segunda das duas');
    await page.rightClick(await wordsOf(page, 'Segunda das duas'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', /^Selecionar: Primeira das/);
    await page.see('2 selecionadas');
    await page.click('button', 'Apagar');
    await page.see('Deseja apagar as mensagens?');
    await page.click('button', 'Cancelar');
    await page.see('2 selecionadas');
    assert.equal(deletions().length, 2);
    await page.click('button', 'Apagar');
    await page.click('button', 'Apagar para mim');
    await until('both to go', async () => !(await page.sees('das duas', hers)));
    await page.see('2 mensagens apagadas para mim');
    await page.gone('button', 'Cancelar a seleção');
    assert.deepEqual(deletions().slice(2), [
      [chat, 'me'],
      [chat, 'me'],
    ]);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send', 'delete'] },
);

scenario(
  'a message is edited in a window that shows it, and changes only when WhatsApp accepts',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Que horas?');
    await seesLast(page, 'Que horas?');
    const hers = await wordsOf(page, 'Que horas?');
    await page.rightClick(hers);
    await page.find('menuitem', 'Apagar');
    assert.deepEqual(await page.all('menuitem', 'Editar'), []);
    await page.press('Escape');

    await page.click('textbox', 'Mensagem');
    await page.type('as cinco');
    await page.press('Enter');
    await seesLast(page, 'as cinco');
    await until('the message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.tick === 'Entregue';
    });
    const open = async () => {
      await page.rightClick(await wordsOf(page, 'as cinco'));
      await page.click('menuitem', 'Editar');
      return page.find('dialog', 'Editar mensagem');
    };
    const edits = () =>
      account.actions
        .filter(({ command }) => command === 'edit')
        .map(({ jid, text }) => [jid, text]);

    // The text is there with the keyboard at its end. Esc leaves without saving.
    const dialog = await open();
    assert.ok(await page.sees('as cinco', dialog));
    await page.type(' e meia');
    await page.press('Escape');
    await page.gone('dialog', 'Editar mensagem');
    assert.deepEqual(edits(), []);

    const release = account.holdAnswersTo('edit');
    await open();
    await page.type(' em ponto');
    await page.press('Enter');
    await page.gone('dialog', 'Editar mensagem');
    await page.see('Editando…');
    await seesLast(page, 'as cinco');
    release();
    await seesLast(page, 'as cinco em ponto');
    await page.see('Editada');
    assert.deepEqual(edits(), [
      ['12025550103@s.whatsapp.net', 'as cinco em ponto'],
    ]);
    // A mention has its name in the box, and goes back as its number. What was refused is still
    // there the next time.
    await account.order('mention');
    await seesLast(page, 'as cinco em ponto @Astronauta Pipoca');
    await account.order('refuse');
    await open();
    await page.type(' na praia');
    await page.press('Enter');
    await page.see('Não deu para editar:');
    await until('the end of it', async () => !(await page.sees('Editando…')));
    await account.order('normal');
    await page.click('button', 'Salvar', await open());
    await seesLast(page, 'em ponto @Astronauta Pipoca na praia');
    const mentioned = edits().slice(1);
    assert.equal(mentioned.length, 2);
    for (const [, text] of mentioned)
      assert.match(String(text), /^as cinco em ponto @\d+ na praia$/);
    // The box of the conversation has the keyboard again, and it is empty.
    await page.type('oi');
    const box = await page.find('textbox', 'Mensagem');
    assert.equal(
      await page.run(
        (box) => (box as HTMLTextAreaElement).value,
        box as unknown,
      ),
      'oi',
    );
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send', 'edit'] },
);

scenario(
  'the bar leaves out what is being deleted, and closing is held between two deletions',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    for (const text of ['Uma', 'Duas', 'Três']) {
      await account.receive('Capitão', text);
      await seesLast(page, text);
    }
    const deletions = () =>
      account.actions.filter(({ command }) => command === 'delete').length;

    // The app also hears of it from the journal, and would read the messages again.
    const answer = account.holdAnswersTo(
      ({ command }) => command === 'delete' || command === 'messages',
    );
    await page.rightClick(await wordsOf(page, 'Uma'));
    await page.click('menuitem', 'Apagar');
    await page.click('button', 'Apagar para mim');
    await page.see('Apagando…');
    await page.rightClick(await wordsOf(page, 'Duas'));
    await page.click('menuitem', 'Encaminhar');
    await page.click('checkbox', /^Selecionar: Uma/);
    await page.see('Nem todas podem ser apagadas.');
    answer();
    // Gone from the chat, it is no longer one of the chosen.
    await page.see('1 selecionada');
    await page.click('checkbox', /^Selecionar: Três/);
    await page.see('2 selecionadas');

    await page.click('button', 'Apagar');
    await page.see('Deseja apagar as mensagens?');
    // Between the two there is no action on its way, only one that waits.
    const read = account.holdAnswersTo('messages');
    await page.click('button', 'Apagar para mim');
    await until(
      'the first to have its answer',
      () =>
        deletions() === 2 &&
        !account.pending.some(({ command }) => command === 'delete'),
    );
    await world.pressClose();
    await page.see('Feche de novo para sair assim mesmo.');
    assert.equal(deletions(), 2);
    read();
    await page.see('2 mensagens apagadas para mim');
    assert.equal(deletions(), 3);
  },
  { actions: ['delete'] },
);

scenario(
  'a star shows only when the server has it, from the menu and from the bar',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    for (const text of ['Guarde isto', 'E isto também']) {
      await account.receive('Capitão', text);
      await seesLast(page, text);
    }
    const stars = () =>
      account.actions
        .filter(({ command }) => command === 'star')
        .map(({ value }) => value);
    const starred = async (text: string) =>
      page.run(
        (bubble) =>
          (bubble as HTMLElement).querySelector('[aria-label="Favorita"]') !==
          null,
        (await wordsOf(page, text)) as unknown,
      );

    // The app also hears of it from the journal, and would read the messages again.
    const release = account.holdAnswersTo(
      ({ command }) => command === 'star' || command === 'messages',
    );
    await page.rightClick(await wordsOf(page, 'Guarde isto'));
    await page.click('menuitem', 'Favoritar');
    await page.see('Favoritando…');
    assert.ok(!(await starred('Guarde isto')));
    release();
    await page.see('Mensagem favoritada: 1');
    assert.ok(await starred('Guarde isto'));
    assert.ok(!(await starred('E isto também')));

    // From the bar, only the one without a star is asked for.
    const choose = async () => {
      await page.rightClick(await wordsOf(page, 'E isto também'));
      await page.click('menuitem', 'Encaminhar');
      await page.click('checkbox', /^Selecionar: Guarde/);
      await page.see('2 selecionadas');
    };
    await choose();
    await page.click('button', 'Favoritar');
    await page.gone('button', 'Cancelar a seleção');
    await until('the second star', () => starred('E isto também'));
    assert.deepEqual(stars(), [true, true]);

    await choose();
    await page.click('button', 'Desfavoritar');
    await page.see('Mensagens desfavoritadas: 2');
    assert.ok(!(await starred('Guarde isto')));
    assert.deepEqual(stars(), [true, true, false, false]);
    await page.click('button', 'Desfazer');
    await page.see('Mensagens favoritadas: 2');
    assert.ok(await starred('Guarde isto'));
    assert.deepEqual(stars(), [true, true, false, false, true, true]);

    // The list of the starred ones leads to each in its chat.
    await openChat(page, 'Dona Marmota');
    await page.click('button', 'Mais opções');
    await page.click('menuitem', 'Mensagens favoritas');
    await page.click('option', /^Capitão Cenoura .*Guarde isto/);
    await inConversation(page, 'Capitão Cenoura');
    await page.click('button', 'Voltar às conversas');

    // Nobody knows whether the server took the star out, so it stays.
    await account.order('uncertain');
    await page.rightClick(await wordsOf(page, 'Guarde isto'));
    await page.click('menuitem', 'Desfavoritar');
    await page.see('Sem confirmação ao desfavoritar.');
    assert.ok(await starred('Guarde isto'));
    // It stays until then, over the list.
    await page.click('button', 'Fechar');

    // Its star goes with a message that is deleted for everyone.
    await account.order('normal');
    await openChat(page, 'Clube do Balão');
    const own = await newestOwn(page);
    // It is another bubble once deleted, in the row of the same key.
    const key = await page.run(
      (bubble) =>
        (bubble as HTMLElement).closest<HTMLElement>('[data-key]')!.dataset
          .key!,
      own as unknown,
    );
    const shown = async () =>
      page.run((key) => {
        const row = document.querySelector<HTMLElement>(
          `[data-key="${CSS.escape(key)}"]`,
        );
        return {
          deleted: !!row?.innerText.includes('Mensagem apagada'),
          star: !!row?.querySelector('[aria-label="Favorita"]'),
        };
      }, key);
    await page.rightClick(own);
    await page.click('menuitem', 'Favoritar');
    await until('the star of the own one', async () => (await shown()).star);
    await account.order('unsend');
    await until('its deletion', async () => (await shown()).deleted);
    assert.equal((await shown()).star, false);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['star'] },
);
