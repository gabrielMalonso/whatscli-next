import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { goTo } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** How light what is behind everything is, or over it behind an open photo: from 0 to 255. */
const behind = (page: Page, photo = false): Promise<number> =>
  page.run((photo) => {
    const element = document.querySelector(photo ? '.viewer' : 'body')!;
    const { backgroundColor } = getComputedStyle(
      element,
      photo ? '::backdrop' : null,
    );
    // WebKit gives a mixed color as parts of 1.
    const [red] = backgroundColor.match(/[\d.]+/g)!.map(Number);
    return backgroundColor.startsWith('color(srgb') ? red! * 255 : red!;
  }, photo);

scenario(
  'the app is as light as the desktop, also when it changes, and so is what is behind an open photo',
  async (world) => {
    writeFileSync(world.preferences, '{ "theme": "auto" }', { mode: 0o600 });
    world.desktop('prefer-light');
    const page = await world.open();
    assert.ok((await behind(page)) > 200);

    const row = await goTo(page, 'Mostruário de Mensagens', 'Uma foto com');
    await page.click('button', 'Abrir a foto', row);
    await page.find('dialog', 'Foto');
    // A little darker than the app, so that the photo stands out.
    const light = await behind(page, true);
    assert.ok(light > 180 && light < (await behind(page)) - 20, `${light}`);

    world.desktop('prefer-dark');
    await until('the dark app', async () => (await behind(page)) < 50);
    assert.ok((await behind(page, true)) < 50);
  },
);

scenario(
  'the theme chosen in the settings shows at once and is kept, and each sample keeps its own',
  async (world) => {
    writeFileSync(world.preferences, '{}', { mode: 0o600 });
    world.desktop('prefer-dark');
    const page = await world.open();
    const samples = () =>
      page.run(() =>
        [...document.querySelectorAll('.mini')].map((sample) => {
          const { backgroundColor } = getComputedStyle(sample);
          return parseInt(backgroundColor.match(/\d+/)![0]) > 200;
        }),
      );
    await page.click('button', 'Configurações');
    await page.click('button', 'Aparência');
    for (const [name, theme, light] of [
      ['Claro', 'light', true],
      ['Automático', 'auto', false],
      ['Claro', 'light', true],
      ['Escuro', 'dark', false],
    ] as const) {
      await page.click('radio', name);
      await until(name, async () => (await behind(page)) > 200 === light);
      assert.deepEqual(await samples(), [true, false, true, false]);
      await until(`${theme} to be kept`, () => {
        const kept = readFileSync(world.preferences, 'utf8');
        return JSON.parse(kept).theme === theme;
      });
    }
  },
);
