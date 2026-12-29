import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { chooseAccount } from './support/conversation.ts';
import { scenario } from './support/scenario.ts';

scenario(
  'a chat is muted in this app alone, for as long as was chosen, and unmuted',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 900);
    const muted = () =>
      (
        JSON.parse(readFileSync(world.muted, 'utf8')) as {
          muted: { account: string; jids: string[]; until: number | null }[];
        }
      ).muted;
    const choose = async (item: string) => {
      await page.rightClick(await page.find('option', /^Astronauta Pipoca/));
      await page.click('menuitem', item);
    };
    await choose('Silenciar notificações');
    const dialog = await page.find('dialog', 'Silenciar notificações');
    await page.see('Vale só para as notificações deste app', dialog);
    await page.press('Escape');
    await page.gone('dialog', /./);
    assert.deepEqual(await page.all('option', /Silenciada/), []);

    await choose('Silenciar notificações');
    // From 8 hours to a week, and Enter.
    await page.find('radio', '8 horas');
    await page.press('ArrowDown');
    await page.press('Enter');
    await page.see('Notificações silenciadas');
    // Its unread number stays.
    await page.find(
      'option',
      /^Astronauta Pipoca .*Silenciada.*mensagem não lida/,
    );
    const [mute, ...others] = muted();
    assert.deepEqual(others, []);
    assert.ok(mute!.jids.length === 2, 'both addresses of the person');
    const days = (mute!.until! - Date.now()) / 86_400_000;
    assert.ok(days > 6.9 && days <= 7, `${days} days`);
    assert.equal(statSync(world.muted).mode & 0o777, 0o600);

    await chooseAccount(page, 'Todas as contas');
    await page.find('option', /^Astronauta Pipoca .*Silenciada/);
    await choose('Reativar som das notificações');
    await page.see('Som das notificações reativado');
    await page.gone('option', /Silenciada/);
    assert.deepEqual(muted(), []);
    // No runtime heard of it.
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);
