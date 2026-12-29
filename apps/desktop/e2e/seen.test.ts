import assert from 'node:assert/strict';
import {
  chooseAccount,
  filter,
  findChat,
  finder,
  inConversation,
  openChat,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** She writes to both accounts, from the same number. */
const vera = 'Vera dos Dois Balcões';
const jid = '12025550190@s.whatsapp.net';
const dona = 'Dona Marmota';

/** Longer than the app waits before it reads a chat, so that what it should not do would show. */
async function rest(page: Page): Promise<void> {
  await page.run(() => new Promise<void>((done) => setTimeout(done, 1500)));
}
/** Whether the row says that the chat is unread. */
const isFresh = async (page: Page, name: RegExp): Promise<boolean> =>
  page.run(
    (row) => (row as unknown as HTMLElement).classList.contains('fresh'),
    await findChat(page, name),
  );
/** Another window takes the keyboard from the app, or gives it back. */
const focus = (page: Page, has: boolean): Promise<void> =>
  page.run((has) => {
    document.hasFocus = () => has;
    window.dispatchEvent(new Event(has ? 'focus' : 'blur'));
  }, has);

scenario(
  'a chat is read once as it is seen, in its account, and one marked unread by hand stays so while it is open',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    const page = await world.open();
    await page.resize(960, 900);
    await chooseAccount(page, 'Todas as contas');
    const hers = new RegExp(`^${vera} .*${first.name}\\b`);
    const waits = async () => {
      const block = await page.find('group', 'Esperando você');
      return (await page.all('option', hers, block)).length > 0;
    };
    await until('her place among those that wait', waits);
    await openChat(page, vera, first.name);
    await until('the mark', () => first.seen.length === 1);
    assert.deepEqual(
      first.seen.map(({ command, jid, value }) => [command, jid, value]),
      [['mark-read', jid, true]],
    );
    assert.match(String(first.seen[0]!.ifLatestIncoming), /nova-1/);
    await until('the row', async () => !(await isFresh(page, hers)));
    // It goes to its day, and stays open.
    assert.equal(await waits(), false);
    // Nobody asked for it, so nothing is said.
    assert.deepEqual(await page.all('button', 'Desfazer'), []);

    // At the end of the conversation, what comes is read too.
    await first.receive('Vera', 'Está aí?');
    await until('the second mark', () => first.seen.length === 2);

    await page.rightClick(await findChat(page, hers));
    await page.click('menuitem', 'Marcar como não lida');
    await until('the click', () => first.actions.length === 1);
    await until('her place again', waits);
    await first.receive('Clube', 'Depois de tudo');
    await findChat(page, /Depois de tudo/);
    await rest(page);
    assert.equal(await isFresh(page, hers), true);
    assert.equal(first.seen.length, 2);
    assert.deepEqual(second.seen, []);

    // Until the person comes back to it.
    await openChat(page, vera, second.name);
    await until('the mark of the other account', () => second.seen.length > 0);
    await openChat(page, vera, first.name);
    await until('the third mark', () => first.seen.length === 3);
    await rest(page);
    assert.deepEqual([first.seen.length, second.seen.length], [3, 1]);
    assert.deepEqual(
      first.actions.map(({ command, value }) => [command, value]),
      [['mark-read', false]],
    );
  },
  { actions: ['mark-read'] },
);

scenario(
  'nothing is read behind another window or under one of the app, and the open chat stays among the unread ones until the next',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Clube', 'Quem vem?');
    const page = await world.open();
    await page.resize(960, 900);
    await filter(page, 'Não lidas');
    await focus(page, false);
    await openChat(page, dona);
    await rest(page);
    assert.deepEqual(account.seen, []);
    assert.equal(await isFresh(page, new RegExp(`^${dona}`)), true);

    await focus(page, true);
    await until('the mark', () => account.seen.length === 1);
    await account.receive('Astronauta', 'Depois de tudo');
    await page.see('Depois de tudo');
    assert.equal(await isFresh(page, new RegExp(`^${dona}`)), false);
    await page.press('Control', 'k');
    await page.find('dialog', finder);
    await account.receive('Dona', 'Enquanto isso');
    await rest(page);
    assert.equal(account.seen.length, 1);
    await page.press('Escape');
    await until('the mark of what came', () => account.seen.length === 2);

    await openChat(page, 'Clube do Balão');
    await inConversation(page, 'Clube do Balão');
    await page.gone('option', new RegExp(`^${dona}`));
    await until('the other mark', () => account.seen.length === 3);
  },
);
