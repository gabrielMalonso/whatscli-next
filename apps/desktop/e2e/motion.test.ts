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
