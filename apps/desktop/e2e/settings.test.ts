import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import {
  chooseAccount,
  draft,
  fits,
  openChat,
  position,
  scrollUp,
  staysAt,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const focused = (page: Page): Promise<string> =>
  page.run(() => document.activeElement!.tagName);

scenario(
  'the settings cover a conversation and give it back as it was',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 640);
    await openChat(page, 'Capitão Cenoura');
    await page.type('um rascunho');
    await scrollUp(page, 200);
    const place = (await position(page))!;

    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    assert.deepEqual(await page.all('option', /./), []);
    // None of the keys of what is behind reach it.
    await page.type('/x');
    await page.press('Control', 'k');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    assert.equal(await draft(page), 'um rascunho');
    assert.equal(await focused(page), 'TEXTAREA');
    await staysAt(page, place);

    // By the mouse, from the search, which is on screen too.
    await page.click('combobox', 'Pesquisar conversas e mensagens');
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await page.click('button', 'Configurações');
    await page.gone('dialog', 'Configurações');
    assert.equal(await focused(page), 'INPUT');
    assert.equal(await draft(page), 'um rascunho');
    await staysAt(page, place);

    // An account in the bar leaves them too.
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await chooseAccount(page, 'Todas as contas');
    await page.gone('dialog', 'Configurações');
    await page.find('option', /^Astronauta Pipoca/);
  },
);

scenario(
  'what is chosen in the settings shows at once and is kept, from a damaged file on',
  async (world) => {
    writeFileSync(world.preferences, '{ "color": ', { mode: 0o600 });
    const page = await world.open();
    await page.resize(960, 900);
    const kept = () =>
      JSON.parse(readFileSync(world.preferences, 'utf8')) as Record<
        string,
        unknown
      >;
    const keeps = (name: string, value: unknown) =>
      until(`${name} to be kept`, () => {
        try {
          return kept()[name] === value;
        } catch {
          return false;
        }
      });
    const height = () =>
      page.run(() => document.querySelector<HTMLElement>('.row')!.offsetHeight);
    const colorOf = (selector: string) =>
      page.run(
        (selector) =>
          getComputedStyle(document.querySelector(selector)!).backgroundColor,
        selector,
      );
    const tall = await height();
    await page.rightClick(await page.find('option', /^Clube do Balão/));
    await page.click('menuitem', 'Silenciar notificações');
    await page.find('radio', '8 horas');
    await page.press('Enter');
    await page.find('option', /^Clube do Balão .*Silenciada/);

    await page.click('button', 'Configurações');
    const green = await colorOf('.sample .own');
    await page.click('radio', 'Violeta');
    await until(
      'the sample to change',
      async () => (await colorOf('.sample .own')) !== green,
    );
    await keeps('color', 'violet');
    assert.equal(statSync(world.preferences).mode & 0o777, 0o600);
    await page.click('switch', 'Desenho no fundo da conversa');
    await keeps('pattern', false);

    await page.click('button', 'Lista');
    await page.click('radio', 'Compacta');
    await keeps('compact', true);

    await page.click('button', 'Notificações');
    await page.click('switch', 'Mostrar o texto da mensagem');
    await keeps('text', false);
    await page.click('switch', 'Horário de silêncio');
    await keeps('quiet', true);
    await page.click('button', 'Reativar Clube do Balão');
    await page.gone('button', 'Reativar Clube do Balão');

    await page.press('Escape');
    await page.find('option', /^Clube do Balão/);
    assert.deepEqual(await page.all('option', /Silenciada/), []);
    await until('lower rows', async () => (await height()) < tall);
    // Nothing of a chat or an account is in the file, and no runtime heard of it.
    assert.deepEqual(kept(), {
      color: 'violet',
      pattern: false,
      compact: true,
      notify: true,
      text: false,
      sound: true,
      groups: true,
      quiet: true,
      quietFrom: 20,
      quietTo: 7,
    });
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);

scenario(
  'in the smallest window, the settings show the sections or one of them',
  async (world) => {
    const page = await world.open();
    await page.resize(480, 640);
    await page.click('button', 'Configurações');
    await page.find('button', 'Atalhos');
    assert.deepEqual(await page.all('region', 'Aparência'), []);
    await fits(page);
    await page.click('button', 'Notificações');
    await page.find('region', 'Notificações');
    assert.deepEqual(await page.all('button', 'Atalhos'), []);
    await fits(page);
    await page.click('button', 'Voltar');
    await page.find('button', 'Atalhos');
    await page.press('Escape');
    await page.find('option', /./);
  },
);
