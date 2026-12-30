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

  // The app starts with no account, and the first one changes all that is on screen.
  await page.click('button', new RegExp(`^${first.name}`), settings);
  await page.click('button', 'Remover conta');
  await page.click('button', 'Remover');
  await page.see('Nenhuma conta');
  await page.click('button', 'Adicionar conta');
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
  await page.see('Oficina Nova');
  await page.find('option', /^Dona Marmota/);
  assert.deepEqual(world.listed[0], {
    name: 'Oficina Nova',
    account: 'app-1',
    expectAccount: second.number,
    addedHere: true,
  });
  assert.equal(world.listed.length, 1);
});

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
