import assert from 'node:assert/strict';
import { fits } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario('an account comes in by its QR, or by its number', async (world) => {
  const page = await world.open({ alone: true });
  const [first, second] = world.accounts;
  const newcomer = world.newcomer;
  // One account alone has no list of all, and no way to itself.
  await page.see(first.name);
  await page.find('option', /^Clube do Balão/);
  assert.deepEqual(await page.all('button', /^Todas as contas/), []);
  assert.deepEqual(
    await page.all('button', new RegExp(`^${first.name}, `)),
    [],
  );

  // Given up, nothing stays on and nothing is listed.
  await page.click('button', 'Configurações');
  await page.click('button', 'Contas');
  const settings = await page.find('dialog', 'Configurações');
  await page.click('button', 'Adicionar conta', settings);
  await newcomer.up();
  await qr(page);
  await page.press('Escape');
  await page.gone('dialog', 'Adicionar conta');
  await until('the runtime to stop', () => Promise.resolve(!newcomer.isUp));
  assert.equal(world.listed.length, 1);

  // By its number, with a name, which only the first account of the app does without.
  await page.click('button', 'Adicionar conta', settings);
  await newcomer.up();
  await qr(page);
  await page.resize(480, 640);
  await fits(page);
  await page.click('button', 'Usar o número');
  await page.click('textbox', 'Número com o código do país');
  await page.type('+1 (202) 555-0150');
  await page.press('Enter');
  await page.see('AB3K-9XQ2');
  assert.equal(
    newcomer.commands.find(({ command }) => command === 'pair-code')!.phone,
    '12025550150',
  );
  newcomer.phone = 'read';
  await page.see('Conectando…');
  newcomer.phone = 'confirmed';
  await page.see('+1 202 555-0150');
  // The phone has it already: it does not go away without a name.
  await page.press('Escape');
  await page.click('textbox', 'Nome da conta');
  await page.type('Oficina Nova');
  await page.press('Enter');
  await page.gone('dialog', 'Adicionar conta');
  await page.resize(1200, 800);
  await page.find('option', /^Dona Marmota/);
  assert.deepEqual(world.listed[1], {
    name: 'Oficina Nova',
    account: 'app-1',
    expectAccount: second.number,
    addedHere: true,
  });
  assert.equal(world.listed.length, 2);
});

scenario(
  'without an account the app opens at the QR, and the first one needs no name',
  async (world) => {
    const page = await world.open({ empty: true });
    const { newcomer } = world;
    const [, second] = world.accounts;
    await page.see('Leia com o celular');
    await newcomer.up();
    await qr(page);
    await page.resize(480, 480);
    await fits(page);
    await page.click('button', 'Saiba mais');
    await until('the browser', () => Promise.resolve(world.opened.length > 0));
    assert.deepEqual(world.opened, [
      'https://github.com/gabrielMalonso/whatscli-next/blob/main/apps/desktop/docs/app-nao-oficial.md',
    ]);
    await page.click('button', 'Usar o número');
    await page.find('textbox', 'Número com o código do país');
    await page.click('button', 'Usar o QR code');
    await qr(page);
    await page.resize(1200, 800);
    // The internet goes, and comes back.
    newcomer.phone = 'unreached';
    await page.see('Sem internet');
    newcomer.phone = 'nothing';
    await qr(page);
    newcomer.phone = 'read';
    await page.see('Conectando…');
    newcomer.phone = 'confirmed';
    await page.find('option', /^Dona Marmota/);
    await page.see('WhatsApp');
    assert.deepEqual(world.listed, [
      {
        name: 'WhatsApp',
        account: 'app-1',
        expectAccount: second.number,
        addedHere: true,
      },
    ]);

    // Its chats can be used while the others come.
    const history = 'Conversas chegando';
    await page.find('progressbar', history);
    await second.order('history 40');
    await until('the percentage', async () => (await percent(page)) === '40');
    await page.click('option', /^Dona Marmota/);
    await page.find('textbox', /^Mensagem/);
    await second.order('history 100');
    await page.gone('progressbar', history);

    // Without the last one it is the same page, which now waits to be asked.
    await page.click('button', 'Configurações');
    await page.click('button', 'Contas');
    const settings = await page.find('dialog', 'Configurações');
    await page.click('button', /^WhatsApp/, settings);
    await page.click('button', 'Remover conta');
    await page.click('button', 'Remover');
    await page.see('Leia com o celular');
    await page.find('button', 'Mostrar o QR');
    assert.deepEqual(world.listed, []);
    assert.equal(world.startsAnother, false);
    await page.click('button', 'Mostrar o QR');
    await until('the next account to start', () =>
      Promise.resolve(world.startsAnother),
    );
  },
);

scenario(
  'an app that ended before the account came in finishes it by itself',
  async (world) => {
    let page = await world.open({ empty: true });
    const { newcomer } = world;
    await newcomer.up();
    await qr(page);
    newcomer.phone = 'read';
    await page.see('Conectando…');
    page = await world.reopen();
    await newcomer.up();
    await page.see('Conectando…');
    newcomer.phone = 'confirmed';
    await page.find('option', /^Dona Marmota/);
    assert.equal(world.listed.length, 1);
    assert.equal(world.listed[0]!.name, 'WhatsApp');
    assert.equal(world.listed[0]!.account, 'app-1');
  },
);

scenario(
  'a number that the app already has is not added, and stays as it was',
  async (world) => {
    const page = await world.open();
    const { newcomer } = world;
    const [, second] = world.accounts;
    await page.find('button', new RegExp(`^${second.name}, Conectada`));
    await page.click('button', 'Configurações');
    await page.click('button', 'Adicionar conta');
    await newcomer.up();
    await qr(page);
    newcomer.phone = 'read';
    await page.see('Conectando…');
    newcomer.phone = 'confirmed';
    await page.see('Esta conta já está no app');
    const unlinked = newcomer.commands.filter(
      ({ command }) => command === 'unlink',
    );
    assert.equal(unlinked.length, 1);
    // Another try would end the same: it opens the one that is there.
    await page.see(second.name, await page.find('dialog', 'Adicionar conta'));
    await page.click('button', 'Abrir conta');
    await page.gone('dialog', 'Adicionar conta');
    const current = await page.run(
      () =>
        document.querySelector<HTMLElement>('.account[aria-current=true]')!
          .title,
    );
    assert.ok(current.startsWith(second.name));
    assert.equal(newcomer.isUp, false);
    assert.equal(world.listed.length, 3);
    await page.find('button', new RegExp(`^${second.name}, Conectada`));
  },
);

const percent = (page: Page): Promise<string | null> =>
  page.run(
    () =>
      document.querySelector('.arriving-line')?.getAttribute('aria-valuenow') ??
      null,
  );

async function qr(page: Page): Promise<void> {
  await until('the QR', () =>
    page.run(
      (selector) =>
        (document.querySelector<HTMLImageElement>(selector)?.naturalWidth ??
          0) > 0,
      'img[alt="QR code para ler no celular"]',
    ),
  );
}
