import assert from 'node:assert/strict';
import { openChat, seesLast } from './support/conversation.ts';
import type { Element } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'a reaction leaves once, for the message of its menu',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    await account.receive('Capitão', 'Vamos?');
    await seesLast(page, 'Vamos?');
    const bubble = await page.run(
      () =>
        [...document.querySelectorAll('[data-key] .bubble')].at(
          -1,
        ) as unknown as Element,
    );
    await page.rightClick(bubble);
    // What comes meanwhile does not take the place of the message.
    await account.receive('Capitão', 'Esqueça');
    await seesLast(page, 'Esqueça');
    assert.deepEqual(account.actions, []);
    await page.click('menuitemradio', 'Reagir com 👍');
    await until('the reaction in its bubble, no longer on its way', () =>
      page.run(
        (bubble) =>
          (bubble as unknown as HTMLElement).querySelector(
            '[aria-label="Reações"]',
          )?.textContent === '👍' &&
          !document.querySelector('[aria-label="Reação a caminho"]'),
        bubble,
      ),
    );
    assert.deepEqual(
      account.actions.map(({ command, jid, emoji }) => [command, jid, emoji]),
      [['react', '12025550103@s.whatsapp.net', '👍']],
    );
    assert.deepEqual(other.actions, []);
  },
  { actions: ['react'] },
);

scenario(
  'a chat is not marked read when something arrives with its menu open',
  async (world) => {
    const page = await world.open();
    // Tall enough for the chat without scrolling: what arrives takes it to the top of the list.
    await page.resize(960, 900);
    const [account] = world.accounts;
    const openMenu = async () =>
      page.rightClick(await page.find('option', /^Dona Marmota/));
    await openMenu();
    await page.find('menuitem', 'Marcar como lida');
    await account.receive('Dona', 'Espere');
    await page.see('Espere');
    await page.click('menuitem', 'Marcar como lida');
    await page.see('“Dona Marmota” como lida: chegou mensagem nova.');

    // With the message on screen, the person can.
    await openMenu();
    await page.click('menuitem', 'Marcar como lida');
    await page.see('Conversa marcada como lida');
    const [first, second, ...more] = account.actions;
    assert.deepEqual(more, []);
    assert.ok(first!.ifLatestIncoming);
    assert.notEqual(first!.ifLatestIncoming, second!.ifLatestIncoming);
    assert.notEqual(first!.key, second!.key);
  },
  { actions: ['mark-read'] },
);
