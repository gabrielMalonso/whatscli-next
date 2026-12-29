import assert from 'node:assert/strict';
import {
  lastRow,
  messageWith,
  onOneLine,
  openChat,
  seesLast,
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
    await until('the message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.text.includes('Guarde o mapa') && row.tick === 'Entregue';
    });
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
