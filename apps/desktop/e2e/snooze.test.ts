import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { chooseAccount, search } from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario(
  'a chat is put off in this app alone, comes back when asked or when the person writes, and is found meanwhile',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(960, 900);
    const choose = async (...items: (string | RegExp)[]) => {
      await page.rightClick(await page.find('option', /^Dona Marmota/));
      for (const item of items) await page.click('menuitem', item);
    };
    const kept = () =>
      (
        JSON.parse(readFileSync(world.snoozed, 'utf8')) as {
          snoozed: { account: string; jids: string[]; until: number }[];
        }
      ).snoozed;
    const away = /^Adiadas 1$/;

    // Only what has a time to come, with its hour.
    await choose('Adiar', /^Amanhã, 9:00$/);
    await page.see('Adiada: amanhã, 9:00');
    await page.gone('option', /^Dona Marmota/);
    const [snooze, ...others] = kept();
    assert.deepEqual(others, []);
    assert.equal(new Date(snooze!.until).getHours(), 9);
    assert.equal(statSync(world.snoozed).mode & 0o777, 0o600);
    assert.ok(!/Marmota/.test(readFileSync(world.snoozed, 'utf8')));

    await page.click('button', 'Desfazer');
    await page.find('option', /^Dona Marmota/);
    await page.gone('button', away);

    // Open, it says when each one comes back.
    await choose('Adiar', /^Daqui a 1 hora/);
    await page.gone('option', /^Dona Marmota/);
    await page.click('button', away);
    await page.find(
      'option',
      /^Dona Marmota .*Adiada/,
      await page.find('group', 'Adiadas'),
    );
    await choose('Trazer de volta');
    await page.see('Conversa de volta');
    await page.gone('button', away);
    assert.deepEqual(kept(), []);

    // It is found meanwhile, and in the list of all the accounts it is away too.
    await choose('Adiar', /^Amanhã/);
    await search(page, 'marmota');
    await page.find('option', /^Dona Marmota .*Adiada/);
    await page.press('Escape');
    await chooseAccount(page, 'Todas as contas');
    await page.find('button', away);

    await account.receive('Dona', 'Voltei antes');
    await page.find(
      'option',
      /^Dona Marmota .*Voltei antes/,
      await page.find('group', 'Esperando você'),
    );
    await page.gone('button', away);
    // No runtime heard of it.
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);
