import assert from 'node:assert/strict';
import { fits } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const actions = ['relink', 'pair-qr', 'pair-code'];
const again = 'Ler o QR de novo';

scenario(
  'an account that the phone took out comes back by the QR, with its chats',
  async (world) => {
    const page = await world.open({ alone: true });
    const [first] = world.accounts;
    const listed = world.listed;
    const clube = /^Clube do Balão/;
    await page.click('option', clube);
    await page.find('textbox', /^Mensagem/);

    await first.order('phone out');
    await page.see('O celular desligou este computador');
    await page.see('Suas conversas continuam aqui.');
    await page.resize(480, 480);
    await fits(page);

    // Given up, it is as it was, and can be tried again.
    await page.click('button', again);
    await qr(page);
    await fits(page);
    await page.click('button', 'Cancelar');
    await page.see('Suas conversas continuam aqui.');
    await until('it to be given up', () =>
      Promise.resolve(first.commands.some(({ cancel }) => cancel === true)),
    );
    await page.resize(1200, 800);

    // Another number reads it.
    await page.click('button', again);
    await qr(page);
    await first.order('phone other');
    await page.see('Outro número leu o QR');
    await page.see('Nada mudou aqui. Use o celular do +1 202 555-0100.');

    // By a code, which needs no number typed, and without internet for a moment.
    await page.click('button', again);
    await qr(page);
    await page.click('button', 'Usar o número');
    await page.see('AB3K-9XQ2');
    await first.order('phone unreached');
    await page.see('Sem internet');
    await first.order('phone back');
    await qr(page);

    // The app ends in the middle.
    const reopened = await world.reopen();
    await reopened.see('Suas conversas continuam aqui.');
    await reopened.click('button', again);
    await qr(reopened);
    await first.order('phone read');
    await reopened.see('Conectando…');
    await first.order('phone linked');
    await reopened.find('option', clube);
    assert.deepEqual(world.listed, listed);
    assert.ok(!world.log.includes('iVBOR'), 'the QR is in no log');
  },
  { actions },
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
