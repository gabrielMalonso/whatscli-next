import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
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
    // The words of each message that grew, and how far what is above came from.
    await page.run(() => {
      const { dataset } = document.body;
      dataset.grew = '';
      document.addEventListener('animationstart', (event) => {
        const { animationName, target } = event;
        const element = target as HTMLElement;
        if (animationName === 'conversation-arrives')
          dataset.grew += `${element.querySelector('.selectable')!.textContent} `;
        if (animationName === 'conversation-rise')
          dataset.by = element.style.getPropertyValue('--by');
      });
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
      document.addEventListener('animationstart', ({ animationName }) => {
        const { height } = document
          .querySelector('.composer .box')!
          .getBoundingClientRect();
        if (animationName.startsWith('composer-'))
          dataset.moved += `${animationName} ${height} `;
      });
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
    assert.equal(
      await page.run(() => document.querySelector('textarea')!.value),
      'ja vou',
    );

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
    await page.click('button', 'Desfazer');
    await page.find('option', /^Dona Marmota/);
    answer();
    await still(page);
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
