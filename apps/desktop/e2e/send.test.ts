import assert from 'node:assert/strict';
import {
  delivered,
  draft,
  findChat,
  messageWith,
  onOneLine,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const unconfirmed = 'Não confirmada. Confira no celular.';

scenario(
  'a message leaves once, also with Enter twice and without an answer',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const chat = '12025550103@s.whatsapp.net';
    const sent = () =>
      account.actions.map(({ command, jid, text }) => [command, jid, text]);
    await openChat(page, 'Capitão Cenoura');

    await page.click('textbox', 'Mensagem');
    await page.type('Guarde o mapa');
    await page.press('Enter');
    await page.press('Enter');
    await seesLast(page, 'Guarde o mapa');
    // A second send would be there long before the first is told as delivered.
    await delivered(page, 'Guarde o mapa');
    assert.deepEqual(sent(), [['send', chat, 'Guarde o mapa']]);

    // The runtime records the next one without knowing its end, and its answer is lost.
    await account.order('uncertain');
    account.loseAnswerTo('send');
    await page.type('Queime o mapa');
    await page.press('Enter');
    await page.see(unconfirmed);
    // The words take the room of the time beside them. Larger, as with the wider letters of
    // other systems: with the ones of Linux there is room for both.
    await page.resize(480, 640);
    // WebKit scales the scroll position too. Undone before the app draws, the size is the old one
    // and the position is not, which to the app is a person who scrolled away from the end.
    const zoom = async (scale: string) => {
      await page.run((scale) => {
        document.documentElement.style.zoom = scale;
      }, scale);
      await page.drawn();
    };
    await zoom('1.5');
    const row = await messageWith(page, 'Queime o mapa');
    await onOneLine(page, row, '\\d\\d:\\d\\d');
    await zoom('1');
    const lost = account.actions.find(({ text }) => text === 'Queime o mapa')!;

    // Back, the app asks what came of it, and does not send it again.
    await account.down();
    await page.see('As mensagens podem estar atrasadas.');
    const before = account.commands.length;
    await account.up();
    await until('the app to ask about the lost send', () =>
      account.commands
        .slice(before)
        .some(({ command, key }) => command === 'request' && key === lost.key),
    );
    // A resend after that answer would leave before the app shows what comes next.
    await account.receive('Capitão', 'Que mapa?');
    await seesLast(page, 'Que mapa?');
    await page.see(unconfirmed);
    assert.deepEqual(sent(), [
      ['send', chat, 'Guarde o mapa'],
      ['send', chat, 'Queime o mapa'],
    ]);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send'] },
);

scenario(
  'what is written without a connection leaves once when it comes back, in order',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const sent = () => account.actions.map(({ text }) => text);
    await openChat(page, 'Capitão Cenoura');
    await account.order('offline');
    await page.see('Esta conta está sem conexão com o WhatsApp.');
    await page.click('textbox', 'Mensagem');
    for (const text of ['Içar a vela', 'Olhar o mapa', 'Levantar a âncora']) {
      await page.type(text);
      await page.press('Enter');
      await seesLast(page, text);
    }
    await page.type('Terra à vista');
    // Given up, it comes back before what is being written.
    await page.rightClick(await wordsOf(page, 'Olhar o mapa'));
    await page.click('menuitem', 'Cancelar envio');
    assert.deepEqual(sent(), []);
    await account.order('online');
    await delivered(page, 'Levantar a âncora');
    assert.deepEqual(sent(), ['Içar a vela', 'Levantar a âncora']);
    await page.find('textbox', 'Mensagem');
    assert.equal(await draft(page), 'Olhar o mapa\nTerra à vista');
    assert.deepEqual(other.actions, []);
  },
  { actions: ['send'] },
);

scenario(
  'what was written and did not leave is in its box when the app opens again, and stays there',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.type('Pão e água');
    await openChat(page, 'Capitão Cenoura');
    await account.order('offline');
    await page.see('Esta conta está sem conexão com o WhatsApp.');
    await page.click('textbox', 'Mensagem');
    await page.type('Içar a vela');
    await page.press('Enter');
    await seesLast(page, 'Içar a vela');
    await page.type('Terra à vista');
    await until('the text on the disk', () =>
      world.drafts.text.includes('Terra à vista'),
    );
    assert.equal(world.drafts.mode, 0o600);

    const again = await world.reopen();
    await account.order('online');
    await findChat(again, /^Clube do Balão.*Rascunho:.*Pão e água/);
    await openChat(again, 'Capitão Cenoura');
    assert.equal(await draft(again), 'Içar a vela\nTerra à vista');
    assert.deepEqual([...account.actions, ...other.actions], []);

    await again.press('Enter');
    await delivered(again, 'Terra à vista');
    assert.equal(account.actions.length, 1);
    await until('the text to leave the disk', () => {
      const { text } = world.drafts;
      return !text.includes('Terra à vista') && text.includes('Pão e água');
    });
  },
  { actions: ['send'] },
);
