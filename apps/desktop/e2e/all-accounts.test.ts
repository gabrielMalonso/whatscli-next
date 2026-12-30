import assert from 'node:assert/strict';
import type { Page } from './support/page.ts';
import {
  chooseAccount,
  draft,
  findChat,
  fits,
  inConversation,
  lastRow,
  messageWith,
  search,
} from './support/conversation.ts';
import { choose } from './support/files.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** She writes to both accounts, from the same number. */
const vera = 'Vera dos Dois Balcões';
const jid = '12025550190@s.whatsapp.net';
const all = 'Todas as contas';

/** Opens her chat of that account, and waits for the text box to be of that account too. */
async function openHers(page: Page, account: string): Promise<void> {
  // Answered, she is below everyone who waits, in both accounts.
  const row = new RegExp(`^${vera} .*${account}\\b`);
  const { shown } = await until('the rows', async () => ({
    shown: (await page.all('option', row)).length > 0,
  }));
  if (!shown) await search(page, vera);
  await page.click('option', row);
  await until(`the text box of ${account}`, () =>
    page.run(
      (account) =>
        [
          document.querySelector('.conversation header')!,
          document.querySelector('#answers')!,
        ].every((element) => element?.textContent.includes(account)),
      account,
    ),
  );
}

const writes = (page: Page, text: string) =>
  until(`the draft "${text}"`, async () => (await draft(page)) === text);

scenario(
  'one person in two accounts has two chats, and what is done in each stays in its account',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    const page = await world.open();
    await chooseAccount(page, all);
    await openHers(page, first.name);
    await page.type('Da livraria');
    await writes(page, 'Da livraria');

    await openHers(page, second.name);
    assert.equal(await draft(page), '');
    await page.type('Da oficina');
    await page.press('Enter');
    await until('the send', () => second.actions.length === 1);
    assert.deepEqual(
      second.actions.map(({ command, jid, text }) => [command, jid, text]),
      [['send', jid, 'Da oficina']],
    );

    // The draft waited in its own account, also in the list of that account alone.
    await openHers(page, first.name);
    await writes(page, 'Da livraria');
    await chooseAccount(page, first.name);
    await page.click('option', new RegExp(`^${vera}`));
    await writes(page, 'Da livraria');

    await chooseAccount(page, all);
    // Seen on screen, it was read by then.
    await until('the mark', () => first.seen.length === 1);
    await page.rightClick(
      await findChat(page, new RegExp(`^${vera} .*${first.name}\\b`)),
    );
    await page.click('menuitem', 'Marcar como não lida');
    await page.see(`${first.name}: Marcada como não lida`);
    assert.deepEqual(
      first.actions.map(({ command, jid, value }) => [command, jid, value]),
      [['mark-read', jid, false]],
    );
    assert.equal(second.actions.length, 1);
  },
  { actions: ['send', 'mark-read'] },
);

scenario(
  'an account that goes away in the middle of a send hides nothing of the others',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    const page = await world.open();
    await chooseAccount(page, all);
    // It never had a runtime, and is said to be missing from the start.
    await page.see(`${world.stopped}: Desconectada.`);
    await openHers(page, second.name);
    // Nor does the history, which has it as soon as the runtime does.
    const answer = second.holdAnswersTo(
      ({ command }) => command === 'send' || command === 'messages',
    );
    await page.type('Chegou?');
    await page.press('Enter');
    await until('the send', () => second.actions.length === 1);
    await second.down();
    answer();
    await page.see('Não confirmada. Confira no celular.');
    await page.see(`${second.name}: Desconectada.`);
    await page.see('os números podem estar incompletos');

    await first.receive('Vera', 'A livraria continua aberta');
    await page.find(
      'option',
      new RegExp(`^${vera} .*A livraria continua aberta.*${first.name}\\b`),
    );
    await openHers(page, first.name);
    assert.equal(await draft(page), '');

    // Back, it is asked what came of the message, which is not sent again by either.
    const before = second.commands.length;
    await second.up();
    await until('the app to ask about the lost send', () =>
      second.commands
        .slice(before)
        .some(({ command }) => command === 'request'),
    );
    assert.equal(second.actions.length, 1);
    assert.equal(first.actions.length, 0);
  },
  { actions: ['send'] },
);

scenario(
  'a file that hangs in one account holds only its own queue, and nothing leaves twice when that account goes away',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    const page = await world.open();
    await page.resize(1200, 900);
    const names = (account: typeof first) =>
      account.actions.map(({ command, fileName }) => [command, fileName]);
    const hung = [['send-media', 'conserto.txt']];
    await chooseAccount(page, all);
    await openHers(page, second.name);
    // Read without a doubt: an uncertain mark is taken back, and the rows move under a click.
    await until('the mark', () => second.seen.length === 1);
    // The runtime does not know its end either, and the app hears only that the file may come.
    await second.order('uncertain');
    second.holdAnswersTo('send-media', 1);
    await choose(page, 'Escolher: Documento', ['conserto.txt', 'recibo.txt']);
    await page.find('button', 'Tirar recibo.txt');
    // The same person in the other account has no file waiting.
    await openHers(page, first.name);
    await until('the mark', () => first.seen.length === 1);
    assert.equal(
      await page.sees('conserto', await page.find('region', vera)),
      false,
    );
    assert.deepEqual(await page.all('button', 'Enviar'), []);
    await openHers(page, second.name);
    await page.click('button', 'Enviar');
    const repair = await messageWith(page, 'conserto');
    const receipt = await messageWith(page, 'recibo');
    await page.find('progressbar', 'Enviando ao WhatsApp', repair);
    await page.find('progressbar', 'Na fila', receipt);

    await openHers(page, first.name);
    await choose(page, 'Escolher: Documento', ['livro.txt']);
    await page.click('button', 'Enviar');
    await until('the file of the other account to be delivered', async () => {
      const row = await lastRow(page);
      return row?.text.includes('livro') && row.tick === 'Entregue';
    });
    // Meanwhile the first one still hangs, and the one behind it still waits.
    assert.deepEqual(names(second), hung);

    await openHers(page, second.name);
    await page.find(
      'progressbar',
      'Na fila',
      await messageWith(page, 'recibo'),
    );
    await second.down();
    await page.see(
      'Não confirmada. Confira no celular.',
      await messageWith(page, 'conserto'),
    );
    // Nothing of this one left, so it can go again, but only on a click.
    const waiting = await messageWith(page, 'recibo');
    await page.see('Não enviada:', waiting);
    await page.find('button', 'Tentar de novo', waiting);

    await page.see(`${second.name}: Desconectada.`);
    const before = second.commands.length;
    await second.up();
    await until('the app to ask about the lost file', () =>
      second.commands
        .slice(before)
        .some(
          ({ command, key }) =>
            command === 'request' && key === second.actions[0]!.key,
        ),
    );
    // A second send would leave before the app shows what comes next.
    await second.receive('Vera', 'E o conserto?');
    await page.see('E o conserto?', await page.find('region', vera));
    await page.see(
      'Não confirmada. Confira no celular.',
      await messageWith(page, 'conserto'),
    );
    await page.see('Não enviada:', await messageWith(page, 'recibo'));
    assert.deepEqual(names(second), hung);
    assert.partialDeepStrictEqual(second.actions[0], {
      jid,
      expectAccount: '12025550150',
    });
    assert.deepEqual(names(first), [['send-media', 'livro.txt']]);
    await openHers(page, first.name);
    for (const name of ['conserto', 'recibo'])
      assert.equal(
        await page.sees(name, await page.find('region', vera)),
        false,
      );
  },
  { actions: ['send-media'] },
);

scenario(
  'the panel of a chat says its account and searches only there, also in a narrow window',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Combinado, livraria!');
    await second.receive('Vera', 'Combinado, oficina!');
    const page = await world.open();
    await page.resize(480, 640);
    await chooseAccount(page, all);
    await openHers(page, second.name);
    await fits(page);
    await page.click('button', vera);
    const details = await page.find('region', 'Dados do contato');
    await page.see(second.name, details);
    await fits(page);

    await page.click('button', 'Buscar', details);
    const panel = await page.find('region', 'Buscar na conversa');
    await page.see(second.name, panel);
    await page.type('combinado,');
    await page.find('button', /Combinado, oficina!/, panel);
    assert.equal(await page.sees('Combinado, livraria!', panel), false);
    await fits(page);
    const searches = (account: typeof first) =>
      account.commands.filter(
        ({ command, query }) => command === 'search' && query === 'combinado,',
      ).length;
    assert.deepEqual([searches(first), searches(second) > 0], [0, true]);
  },
);

scenario(
  'a member of a group leads to the chat with the account of the group',
  async (world) => {
    const [first, second] = world.accounts;
    await second.receive('Clube', 'Sábado tem balão');
    const page = await world.open();
    await chooseAccount(page, all);
    await search(page, 'Sábado tem');
    await page.click('option', /Sábado tem balão/);
    await inConversation(page, 'Clube do Balão');
    await page.click('button', 'Clube do Balão');
    await page.click('button', '12 membros');
    await page.click('button', vera);
    await page.click('button', 'Conversar');
    await inConversation(page, vera);
    await page.see(second.name, await page.find('region', vera));
    const opened = (account: typeof first) =>
      account.commands.some(({ command }) => command === 'group');
    assert.deepEqual([opened(first), opened(second)], [false, true]);
  },
);
