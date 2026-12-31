import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scenario } from './support/scenario.ts';
import type { World } from './support/world.ts';

/** As if the app had brought it, which it never does on Linux. No package goes with it. */
function wait(world: World, tried: boolean): void {
  const folder = join(dirname(world.preferences), 'updates');
  mkdirSync(folder, { mode: 0o700 });
  const kept = { version: '99.0.0', manifest: {}, tried };
  writeFileSync(join(folder, 'update.json'), JSON.stringify(kept), {
    mode: 0o600,
  });
}

scenario(
  'one line says that a newer version waits, and what became of it',
  async (world) => {
    wait(world, false);
    const page = await world.open();
    // The narrowest list has all of its words.
    const cut = () =>
      page.run(() => {
        const text = document.querySelector<HTMLElement>('.updating span')!;
        return text.scrollWidth - text.clientWidth;
      });
    for (const width of [960, 480]) {
      await page.resize(width, 640);
      await page.find('button', 'Reiniciar');
      assert.equal(await cut(), 0, `${width}`);
    }
    await page.click('button', 'Reiniciar');
    // Nothing updates itself on Linux: this version goes on.
    await page.find('button', 'Tentar de novo');
    await page.gone('button', 'Reiniciar');
    assert.equal(
      await page.run(() => document.querySelector('.updating')!.textContent),
      'Não deu para atualizarTentar de novo',
    );
    assert.equal(await cut(), 0);
  },
);

scenario('the settings say which version this is', async (world) => {
  const page = await world.open();
  await page.resize(960, 640);
  await page.click('button', 'Configurações');
  await page.click('button', 'Sobre');
  await page.find('button', 'Saiba mais');
  const said = await page.run(
    () => document.querySelector('.about')!.textContent,
  );
  assert.match(said, /^Versão \d+\.\d+\.\d+App não oficial\. Saiba mais$/);
  await page.click('button', 'Saiba mais');
  await page.gone('button', 'Procurar');
});
