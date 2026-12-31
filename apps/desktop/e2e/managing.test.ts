import assert from 'node:assert/strict';
import {
  chooseAccount,
  fits,
  openChat,
  seesLast,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'an account is turned off, comes back, gets another name and leaves the app',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await page.find('button', new RegExp(`^${second.name}, Conectada`));
    await openChat(page, 'Clube do Balão');

    // The accounts are what the settings begin with.
    await page.click('button', 'Configurações');
    await page.click('button', new RegExp(`^${second.name}`), await settings());
    await page.find('group', second.name);
    await page.click('switch', 'Ligada');
    await page.find('button', `${second.name}, Desativada`);
    assert.equal(world.listed[1]!.active, false);
    // Off, nobody turned it on.
    assert.ok(!(await page.sees('Ligada por fora do app')));
    // The test started its runtime, so the app leaves it on, but asks nothing more of it.
    const asked = second.commands.length;
    await first.receive('Clube', 'A reunião é no telhado');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    await chooseAccount(page, first.name);
    await page.see('A reunião é no telhado');
    assert.equal(second.commands.length, asked);
    await page.click('button', `${second.name}, Desativada`);
    await page.see(`${second.name} está desativada`);
    await page.click('button', 'Ativar');
    await page.find('button', new RegExp(`^${second.name}, Conectada`));
    await page.find('option', /^Dona Marmota/);
    assert.equal('active' in world.listed[1]!, false);

    // A click around the window keeps the name that is being written.
    await page.click('button', 'Configurações');
    await page.click('button', new RegExp(`^${second.name}`), await settings());
    await page.click('textbox', 'Nome');
    await page.press('Control', 'a');
    await page.type('Oficina');
    await page.clickAt(5, 200);
    await page.gone('dialog', 'Configurações');
    await until('the name to be kept', () =>
      Promise.resolve(world.listed[1]!.name === 'Oficina'),
    );

    await page.resize(480, 640);
    await page.click('button', 'Configurações');
    await page.click('button', 'Contas');
    await page.click('button', /^Oficina/, await settings());
    await page.see('Ligada por fora do app');
    await fits(page);
    await page.click('textbox', 'Nome');
    await page.press('Control', 'a');
    await page.type('Oficina Nova');
    await page.press('Enter');
    await page.find('button', /^Oficina Nova, Conectada/);
    await until('the name to be kept', () =>
      Promise.resolve(world.listed[1]!.name === 'Oficina Nova'),
    );

    await page.click('button', 'Remover conta');
    await page.see('O histórico fica neste computador.');
    await page.press('Escape');
    await page.gone('dialog', /^Remover/);
    assert.equal(world.listed.length, 3);
    await page.click('button', 'Remover conta');
    await page.click('button', 'Remover');
    await page.gone('button', /^Oficina Nova/);
    await until('the account to leave the file', () =>
      Promise.resolve(world.listed.length === 2),
    );
    assert.deepEqual(
      world.listed.map(({ expectAccount }) => expectAccount),
      [first.number, '+12025550199'],
    );

    async function settings() {
      return page.find('dialog', 'Configurações');
    }
  },
);

scenario(
  'an account with a text that waits can leave the app',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await second.order('offline');
    await chooseAccount(page, second.name);
    await openChat(page, 'Dona Marmota');
    await page.see('Esta conta está sem conexão com o WhatsApp.');
    await page.click('textbox', 'Mensagem');
    await page.type('Guarde o mapa');
    await page.press('Enter');
    await seesLast(page, 'Guarde o mapa');
    await page.click('button', 'Configurações');
    await page.click(
      'button',
      new RegExp(`^${second.name}`),
      await page.find('dialog', 'Configurações'),
    );
    await page.click('button', 'Remover conta');
    await page.click('button', 'Remover');
    await page.gone('button', new RegExp(`^${second.name}`));
    await page.find('button', new RegExp(`^${first.name}, Conectada`));
    await second.order('online');
    assert.deepEqual(second.actions, []);
  },
);
