import {
  chooseAccount,
  inConversation,
  openChat,
} from './support/conversation.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

scenario(
  'an account without a runtime says why, and the others go on',
  async (world) => {
    const page = await world.open();
    const [first, second] = world.accounts;
    await page.find('button', new RegExp(`^${first.name}, Conectada`));
    await page.find('button', new RegExp(`^${second.name}, Conectada`));

    await second.order('offline');
    const offline = await page.find('button', /^Oficina Exemplo, Sem WhatsApp/);
    // What is drawn is not what a screen reader hears, so both are looked at.
    const drawn = () =>
      page.run((button) => {
        const { textContent } = button as unknown as HTMLElement;
        const sign = (button as unknown as HTMLElement).querySelector('svg');
        return [textContent, sign !== null];
      }, offline);
    await until('the number and the sign', async () => {
      const [text, sign] = await drawn();
      return text === 'OE3' && sign;
    });
    await second.order('online');
    await until('no sign', async () => (await drawn())[1] === false);

    await chooseAccount(page, world.stopped);
    // Nobody ever made an account there, so the app does not start one.
    await page.see('Não há conta do CLI nesse caminho.');
    await page.see('node dist/src/cli.js --data-dir');
    await page.see('+1 202 555-0199, neste computador');

    // While its reason is on screen, the others hear what is new.
    await page.find(
      'button',
      /^Oficina Exemplo, Conectada, 3 conversas não lidas$/,
    );
    await second.receive('Rei', 'O botão dourado apareceu');
    await page.find(
      'button',
      /^Oficina Exemplo, Conectada, 4 conversas não lidas$/,
    );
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
