import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  chooseAccount,
  draft,
  findChat,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const still = (page: Page) =>
  until('nothing to move', () =>
    page.run(() => document.getAnimations().length === 0),
  );

scenario(
  'a new message moves what is above it at the end, and nothing for who reads further up',
  async (world) => {
    writeFileSync(world.preferences, '{ "pace": "loose" }', { mode: 0o600 });
    const page = await world.open();
    await page.resize(1000, 700);
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    // The words of each message that grew, and how far what is above came from. Those that begin in
    // one frame can be told in any order, so they are written in the one of the alphabet.
    await page.run(() => {
      const { dataset } = document.body;
      dataset.grew = '';
      let before = '';
      let together: string[] = [];
      document.addEventListener(
        'animationstart',
        ({ animationName, target }) => {
          const element = target as HTMLElement;
          if (animationName === 'conversation-arrives') {
            // This runs after everything that the same frame tells.
            if (!together.length)
              requestAnimationFrame(() => {
                before = dataset.grew!;
                together = [];
              });
            together.push(
              `${element.querySelector('.selectable')?.textContent} `,
            );
            dataset.grew = before + together.toSorted().join('');
          }
          if (animationName === 'conversation-rise')
            dataset.by = element.style.getPropertyValue('--by');
        },
      );
    });
    const grew = () => page.run(() => document.body.dataset.grew);
    await account.receive('Capitão', 'Primeira');
    await seesLast(page, 'Primeira');
    const state = () =>
      page.run(() => {
        const area = document.querySelector<HTMLElement>(
          '.conversation .area',
        )!;
        const bar = document.querySelector('.history > scroll-bar');
        const top = area.getBoundingClientRect().top;
        return {
          left: area.scrollHeight - area.scrollTop - area.clientHeight,
          shifted: top - area.parentElement!.getBoundingClientRect().top,
          bar: bar && bar.getBoundingClientRect().top - top,
          first: [...area.querySelectorAll<HTMLElement>('[data-key]')]
            .find((row) => row.getBoundingClientRect().bottom > top)!
            .getBoundingClientRect().top,
        };
      });
    await until('it to grow', async () => (await grew()) === 'Primeira ');
    // Two that come one right after the other.
    await account.receive('Capitão', 'Segunda');
    await account.receive('Capitão', 'Terceira');
    await seesLast(page, 'Terceira');
    await still(page);
    const end = await state();
    assert.equal(await grew(), 'Primeira Segunda Terceira ');
    assert.ok(end.left < 8 && Math.abs(end.shifted) < 1, JSON.stringify(end));
    assert.ok(end.bar === null || Math.abs(end.bar) < 1, String(end.bar));

    await page.run(() => {
      document.querySelector('.conversation .area')!.scrollTop -= 400;
    });
    await page.find('button', 'Mais recentes');
    const before = await state();
    await account.receive('Capitão', 'Quarta');
    await page.find('button', 'Novas mensagens');
    const after = await state();
    assert.ok(Math.abs(after.first - before.first) < 1);
    assert.equal(await grew(), 'Primeira Segunda Terceira ');

    // A tall one leaves no hole at the top.
    await page.click('button', 'Novas mensagens');
    await account.receive('Capitão', 'Comprida '.repeat(90));
    await until('it to grow', async () => (await grew())!.includes('Comprida'));
    assert.equal(await page.run(() => document.body.dataset.by), '96px');
    await still(page);
    // What else moves in a message does not make it come again.
    assert.equal(
      await page.run(() => document.querySelectorAll('[data-arrives]').length),
      0,
    );
  },
);

scenario(
  'a reaction jumps out only of a message that had none',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    const fresh = () =>
      page.run(() => [
        document.querySelectorAll('.reactions').length,
        document.querySelectorAll('.reactions.fresh').length,
      ]);
    const [all, none] = await fresh();
    assert.ok(all! > 0);
    assert.equal(none, 0);
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    await page.rightClick(await wordsOf(page, 'Vamos?'));
    await page.click('menuitemradio', 'Reagir com 👍');
    await until('the reaction', async () => (await fresh())[1] === 1);
  },
  { actions: ['react'] },
);

scenario(
  'an answer is drawn in a box that already has its size, and takes the keyboard and a click at once',
  async (world) => {
    writeFileSync(world.preferences, '{ "pace": "loose" }', { mode: 0o600 });
    const page = await world.open();
    await page.resize(1000, 700);
    const [account] = world.accounts;
    await account.receive('Capitão', 'Primeira');
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Segunda');
    await seesLast(page, 'Segunda');
    await still(page);
    // What began to move, and how high the box was then.
    await page.run(() => {
      const { dataset } = document.body;
      dataset.moved = '';
      const high = () =>
        document.querySelector('.composer .box')!.getBoundingClientRect()
          .height;
      const moves = (name: string, height = high()) => {
        if (name.startsWith('composer-')) dataset.moved += `${name} ${height} `;
      };
      const leaves = (target: EventTarget | null) =>
        target instanceof Element && target.matches('.answering.leaving');
      document.addEventListener('animationstart', (event) => {
        if (!leaves(event.target)) moves(event.animationName);
      });
      // What leaves goes from the page as its movement ends. After a slow frame that is before the
      // page hears that it began, so its movement counts when it ends. One that goes from the page
      // earlier does not end.
      new MutationObserver((changes) => {
        const height = high();
        for (const node of changes.flatMap((change) => [...change.addedNodes]))
          if (leaves(node))
            for (const movement of (node as Element).getAnimations())
              movement.finished.then(
                () => moves((movement as CSSAnimation).animationName, height),
                () => {},
              );
      }).observe(document.body, { childList: true, subtree: true });
    });
    const moved = () =>
      page.run(() => {
        const { dataset } = document.body;
        const names = dataset.moved!.split(' ').filter(Boolean);
        dataset.moved = '';
        return names;
      });
    const height = () =>
      page.run(
        () =>
          document.querySelector('.composer .box')!.getBoundingClientRect()
            .height,
      );
    const empty = await height();
    const answer = async (words: string) => {
      await page.rightClick(await wordsOf(page, words));
      await page.click('menuitem', 'Responder');
      await page.find('group', /^Respondendo a/);
    };
    await answer('Segunda');
    await page.type('ja');
    await still(page);
    const full = await height();
    assert.ok(full > empty + 30);
    const came = await moved();
    assert.ok(came.includes('composer-stripe'), came.join());
    for (const at of came.filter((name) => !name.startsWith('composer-')))
      assert.equal(Number(at), full);

    // Only the words of another one move.
    await answer('Primeira');
    await still(page);
    const turned = new Set(await moved());
    assert.deepEqual([...turned], ['composer-slides', String(full)]);

    // One that is left there comes with its chat.
    await openChat(page, 'Clube do Balão');
    await openChat(page, 'Capitão Cenoura');
    await page.find('group', /^Respondendo a/);
    await still(page);
    assert.deepEqual(await moved(), []);

    await page.click('button', 'Cancelar a resposta');
    await page.gone('group', /^Respondendo a/);
    assert.equal(await height(), empty);
    await still(page);
    assert.deepEqual(await moved(), ['composer-drops', String(empty)]);
    assert.equal(
      await page.run(() => document.querySelectorAll('.answering').length),
      0,
    );
    await page.type(' vou');
    assert.equal(await draft(page), 'ja vou');

    // With room under them, the messages stay.
    await page.resize(1000, 900);
    await openChat(page, '~Pipa Vermelha');
    await account.receive('Pipa', 'Terceira');
    await seesLast(page, 'Terceira');
    await still(page);
    await answer('Terceira');
    assert.equal(
      await page.run(() =>
        document
          .querySelector<HTMLElement>('.conversation .area')!
          .style.getPropertyValue('--by'),
      ),
      '0px',
    );
  },
);

scenario(
  'a photo out of sight leaves no mark on a conversation that moves',
  async (world) => {
    const page = await world.open();
    await page.resize(1000, 640);
    await openChat(page, 'Capitão Cenoura');
    await still(page);
    const [left, top, photos] = await page.run(() => {
      const area = document.querySelector('.conversation .area')!;
      const { left, top } = area.getBoundingClientRect();
      area.animate([{ transform: 'translateY(40px)' }], {
        duration: 1,
        fill: 'forwards',
      });
      return [left, top, area.querySelectorAll('.thumbnail').length] as const;
    });
    assert.ok(photos > 0);
    await page.drawn();
    const seen = await page.screenshot();
    await page.run(() => {
      for (const photo of document.querySelectorAll<HTMLElement>('.thumbnail'))
        photo.style.filter = 'none';
    });
    await page.drawn();
    assert.equal(
      await page.changed(seen, await page.screenshot(), [
        left,
        top,
        left + 40,
        top + 80,
      ]),
      0,
    );
  },
);

scenario(
  'an archived chat leaves with the click, and quick changes end with every row in its place',
  async (world) => {
    const page = await world.open();
    await findChat(page, /^Dona Marmota/);
    // The runtime answers only later.
    const answer = world.accounts[0].holdAnswersTo('archive');
    // In one turn of the page, before any frame.
    const seen = await page.run(() => {
      const rows = [
        ...document.querySelectorAll<HTMLElement>('.all [role=option]'),
      ];
      rows
        .find((row) => row.textContent.includes('Dona Marmota'))!
        .querySelector<HTMLElement>('[aria-label=Arquivar]')!
        .click();
      return new Promise<{ left: number; moving: boolean; names: string[] }>(
        (done) => {
          setTimeout(() =>
            done({
              left: document.querySelectorAll('.gone').length,
              moving: document
                .getAnimations()
                .some(({ effect }) =>
                  (effect as KeyframeEffect).target?.matches('.row, .block'),
                ),
              names: [
                ...document.querySelectorAll('.block > [role=option] .title'),
              ].map((title) => title.textContent),
            }),
          );
        },
      );
    });
    assert.equal(seen.names.includes('Dona Marmota'), false);
    assert.ok(seen.left === 1 && seen.moving, JSON.stringify(seen));
    // The toast as it begins to come in: under the mouse, and higher once it is there.
    const undo = await page.find('button', 'Desfazer');
    const at = await page.run((undo) => {
      const button = undo as unknown as HTMLElement;
      button
        .closest('.toast')!
        .animate([{ transform: 'translateY(100%)' }, {}], { duration: 1 })
        .pause();
      const { left, width, top } = button.getBoundingClientRect();
      return { x: left + width / 2, y: (top + innerHeight) / 2 };
    }, undo as unknown);
    // Whoever moves away before letting go changed their mind.
    await page.point(at, 'down');
    await page.point({ ...at, y: at.y - 200 }, 'up');
    await page.drawn();
    assert.deepEqual(await page.all('option', /^Dona Marmota/), []);
    await page.point(at, 'down');
    const isUnder = await page.run(
      (undo, { x, y }) => {
        const button = undo as unknown as HTMLElement;
        for (const move of button.closest('.toast')!.getAnimations())
          move.finish();
        return button.contains(document.elementFromPoint(x, y));
      },
      undo as unknown,
      at,
    );
    assert.equal(isUnder, false);
    await page.point(at, 'up');
    await page.find('option', /^Dona Marmota/);
    answer();
    const [account] = world.accounts;
    await until('the undo', () => account.actions.length > 1);
    await still(page);
    assert.deepEqual(
      account.actions.map(({ value }) => value),
      [true, false],
    );
    const wrong = await page.run(
      () =>
        [...document.querySelectorAll<HTMLElement>('.all .block')].flatMap(
          (block) => {
            const { top } = block.getBoundingClientRect();
            return [...block.querySelectorAll<HTMLElement>('.row')].filter(
              (row) =>
                Math.abs(
                  row.getBoundingClientRect().top -
                    top -
                    parseFloat(row.style.top),
                ) > 1 || row.style.zIndex,
            );
          },
        ).length,
    );
    assert.equal(wrong, 0);
    assert.equal(
      await page.run(() => !!document.querySelector('.gone')),
      false,
    );
  },
  { actions: ['archive'] },
);

scenario(
  'the chats that are away open and close from where they are, and the list above them stays',
  async (world) => {
    const page = await world.open();
    await page.resize(1000, 800);
    const snooze = async (name: RegExp) => {
      const row = await findChat(page, name);
      // Clear of the bar and of the last words, which are over the end of the list.
      await page.run((row) => row.scrollIntoView({ block: 'center' }), row);
      await page.rightClick(row);
      await page.click('menuitem', 'Adiar');
      await page.click('menuitem', /^Amanhã/);
      await page.see('Adiada: amanhã');
      await page.gone('menuitem', /./);
    };
    for (const name of [/^Dona Marmota/, /^Fada Panqueca/, /^Homem Biscoito/])
      await snooze(name);
    await page.find('button', /^Adiadas 3$/);
    await still(page);

    /** Clicks the heading, and holds what moves as it is after so many milliseconds. */
    const click = (ms: number) =>
      page.run((ms) => {
        const list = document.querySelector<HTMLElement>('#chats')!;
        const top = (what: string) =>
          document.querySelector(what)!.getBoundingClientRect().top;
        const hold = (ms: number) => {
          for (const move of document.getAnimations()) {
            move.pause();
            move.currentTime = ms;
          }
        };
        const before = top('.away');
        document.querySelector<HTMLElement>('.away > button')!.click();
        return new Promise<{
          jump: number;
          up: number;
          rows: number[];
          pictures: number;
          list: number[];
        }>((done) => {
          setTimeout(() => {
            hold(0);
            const start = top('.away');
            hold(ms);
            const pictures = [...document.querySelectorAll('.away-rows')];
            done({
              jump: Math.abs(start - before),
              up: start - top('.away'),
              rows: [
                ...document.querySelectorAll('.away [role=option], .away-rows'),
              ].map((row) => Number(getComputedStyle(row).opacity)),
              pictures: pictures.filter((one) => one.matches('[inert]')).length,
              list: [list.scrollTop, top('.all')],
            });
          });
        });
      }, ms);

    const opens = await click(150);
    assert.ok(opens.jump < 1 && opens.up > 20, JSON.stringify(opens));
    const [first, second, third] = opens.rows;
    assert.ok(first! > second! && second! > third!, JSON.stringify(opens));
    const closes = await click(40);
    assert.ok(closes.jump < 1 && closes.up < 0, JSON.stringify(closes));
    assert.deepEqual([closes.rows.length, closes.pictures], [1, 1]);
    const again = await click(0);
    assert.ok(again.jump < 1 && again.rows[0]! > 0, JSON.stringify(again));
    assert.deepEqual([again.rows.length, again.pictures], [3, 0]);
    assert.deepEqual(closes.list, opens.list);
    assert.deepEqual(again.list, opens.list);
    await page.run(() => {
      for (const move of document.getAnimations()) move.play();
    });
    await still(page);
    assert.equal(
      await page.run(() => document.querySelectorAll('[data-moves]').length),
      0,
    );

    // What the app says stands over the list, just above them, and waits while the mouse is on it.
    await page.hover(await page.find('button', 'Configurações'));
    await page.gone('button', 'Desfazer');

    // One more is there at once, and the others stay.
    await page.run(() => {
      document.addEventListener('animationstart', ({ target }) => {
        if ((target as Element).closest('.away'))
          document.body.dataset.moved = '';
      });
    });
    await snooze(/^Lorde Guarda-Chuva/);
    await page.find('button', /^Adiadas 4$/);
    await still(page);
    assert.equal(
      await page.run(() => document.body.matches('[data-moved]')),
      false,
    );
  },
);

scenario(
  'the name of an account opens as the one before closes, and its chats come from the side it is at',
  async (world) => {
    writeFileSync(world.preferences, '{ "pace": "loose" }', { mode: 0o600 });
    const page = await world.open();
    await page.resize(1000, 700);
    const [first, second] = world.accounts;
    await page.run(() => {
      const { dataset } = document.body;
      dataset.sides = '';
      document.addEventListener(
        'animationstart',
        ({ animationName, target }) => {
          const element = target as HTMLElement;
          if (animationName !== 'motion-side') return;
          if (!element.classList.contains('all')) return;
          const { left } = element.getBoundingClientRect();
          const { left: end } = element.parentElement!.getBoundingClientRect();
          dataset.sides += left < end ? 'left ' : 'right ';
        },
      );
    });
    /** The text of each account whose name is open, and what is left of the last movement. */
    const state = () =>
      page.run(() => ({
        open: [...document.querySelectorAll<HTMLElement>('.account')]
          .filter(
            (one) =>
              one.querySelector<HTMLElement>('.drawer')!.offsetWidth > 0 ||
              one.offsetWidth !== one.offsetHeight,
          )
          .map(({ textContent }) => textContent),
        side: document.querySelector('.place')!.getAttribute('data-side'),
        sides: document.body.dataset.sides,
      }));
    const settles = async (name: string, sides: string) => {
      await still(page);
      const { open, ...rest } = await state();
      assert.equal(open.length, 1, open.join());
      assert.ok(open[0]!.endsWith(name), open[0]);
      assert.deepEqual(rest, { side: null, sides });
    };
    await chooseAccount(page, second.name);
    await settles(second.name, 'right ');
    await chooseAccount(page, first.name);
    await settles(first.name, 'right left ');
    // Another one before the first ends: each name goes on from where it is.
    await page.run(
      (names) => {
        for (const name of names)
          [...document.querySelectorAll<HTMLElement>('.account')]
            .find(({ title }) => title.startsWith(name))!
            .click();
      },
      [second.name, 'Todas'],
    );
    await still(page);
    assert.equal((await state()).open.length, 1);
    assert.ok((await state()).open[0]!.endsWith('Todas'));
  },
);
