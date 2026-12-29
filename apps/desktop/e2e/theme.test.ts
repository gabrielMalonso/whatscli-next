import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { goTo } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** How light what is behind everything is, or behind an open photo: from 0 to 255. */
const behind = (page: Page, photo = false): Promise<number> =>
  page.run((photo) => {
    const element = document.querySelector(photo ? '.viewer' : 'body')!;
    const { backgroundColor } = getComputedStyle(
      element,
      photo ? '::backdrop' : null,
    );
    return Math.min(...backgroundColor.match(/\d+/g)!.map(Number));
  }, photo);

scenario(
  'the app is as light as the desktop, also when it changes, and an open photo is always dark',
  async (world) => {
    writeFileSync(world.preferences, '{ "theme": "auto" }', { mode: 0o600 });
    world.desktop('prefer-light');
    const page = await world.open();
    assert.ok((await behind(page)) > 200);

    const row = await goTo(page, 'Mostruário de Mensagens', 'Uma foto com');
    await page.click('button', 'Abrir a foto', row);
    await page.find('dialog', 'Foto');
    assert.ok((await behind(page, true)) < 50);
    await page.press('Escape');

    world.desktop('prefer-dark');
    await until('the dark app', async () => (await behind(page)) < 50);
  },
);
