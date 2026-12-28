import {
  chooseAccount,
  inConversation,
  onOneLine,
  openChat,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario(
  'an account without a runtime says why, and the others go on',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await page.find('button', new RegExp(`${first.name} Conectada`));
    await page.find('button', new RegExp(`${second.name} Conectada`));

    // Two words, which must not break in the narrow bar.
    await second.order('offline');
    const offline = await page.find('button', /Oficina Exemplo Sem WhatsApp/);
    await onOneLine(page, offline, 'Sem WhatsApp');
    await second.order('online');

    await chooseAccount(page, world.stopped);
    await page.see('A pasta da conta existe, mas o runtime está parado.');
    await page.see('node dist/src/cli.js --data-dir');

    // While its reason is on screen, the others hear what is new.
    await page.find('button', /^3 conversas não lidas Oficina/);
    await second.receive('Rei', 'O botão dourado apareceu');
    await page.find('button', /^4 conversas não lidas Oficina/);
    await chooseAccount(page, second.name);
    await page.find('option', /^Rei dos Botões .*O botão dourado apareceu/);
    await chooseAccount(page, first.name);
    await openChat(page, 'Clube do Balão');
    await first.receive('Clube', 'A reunião é no telhado');
    await page.see(
      'A reunião é no telhado',
      await page.find('region', 'Mensagens'),
    );
    await inConversation(page, 'Clube do Balão');
  },
);
