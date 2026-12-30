import assert from 'node:assert/strict';
import { openChat } from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const jid = '12025550122@s.whatsapp.net';
const fields = (page: Page) =>
  page.run(() =>
    [...document.querySelectorAll<HTMLInputElement>('dialog input')].map(
      (field) => (field.type === 'checkbox' ? field.checked : field.value),
    ),
  );
const shows = (page: Page, ...wanted: unknown[]) =>
  until(`the fields ${wanted.join(', ')}`, async () => {
    const now = await fields(page);
    return wanted.every((value, at) => now[at] === value);
  });

scenario(
  'a person is saved from the chat, and changed from the panel, only as often as it is asked',
  async (world) => {
    const [account, other] = world.accounts;
    const page = await world.open();
    await page.resize(1300, 800);
    await openChat(page, '~Pipa Vermelha');

    // It opens with the name of the profile, and to leave does nothing.
    await page.click('button', 'Salvar contato');
    const window = await page.find('dialog', 'Salvar contato');
    await page.see('+1 202 555-0122', window);
    await page.see(account.name, window);
    await shows(page, 'Pipa', 'Vermelha', true);
    await page.press('Escape');
    await page.gone('dialog', /./);

    // Without a connection it says so, and what was written stays.
    await page.click('button', 'Salvar contato');
    await page.find('dialog', 'Salvar contato');
    await page.press('Tab');
    await page.type('Silva');
    await shows(page, 'Pipa', 'Silva', true);
    await account.order('offline');
    await page.see('Sem conexão com o WhatsApp.');
    await page.press('Enter');
    await account.order('online');
    await until('the connection', async () =>
      page.run(
        () => !document.querySelector('dialog .main')!.matches(':disabled'),
      ),
    );
    assert.deepEqual(account.actions, []);
    await shows(page, 'Pipa', 'Silva', true);

    // On its way the window stays, and takes neither Esc nor another Enter.
    const answer = account.holdAnswersTo('save-contact');
    await page.press('Enter');
    await page.find('button', 'Salvando…');
    await page.press('Escape');
    await page.press('Enter');
    await page.find('dialog', 'Salvar contato');
    answer();
    await page.see('Contato salvo');
    await page.gone('dialog', /./);
    await page.find('region', 'Pipa Silva');
    await page.find('option', /^Pipa Silva/);
    await page.gone('button', 'Salvar contato');
    const asked = () => [...account.actions];
    assert.equal(asked().length, 1);
    assert.partialDeepStrictEqual(asked()[0], {
      command: 'save-contact',
      jid,
      firstName: 'Pipa',
      lastName: 'Silva',
      onPhone: true,
      was: { saved: false },
    });

    // Changed from the panel, and WhatsApp does not say whether it has it.
    await page.click('button', 'Pipa Silva');
    await page.find('region', 'Dados do contato');
    await page.click('button', 'Editar contato');
    await page.find('dialog', 'Editar contato');
    await shows(page, 'Pipa', 'Silva', true);
    await page.click('switch', 'Sincronizar com o celular');
    await account.order('uncertain');
    await page.click('button', 'Salvar');
    await page.see('O WhatsApp não confirmou.');
    await shows(page, 'Pipa', 'Silva', false);
    assert.equal(asked().length, 2);
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await page.gone('dialog', /./);
    const [, first, again, ...more] = asked();
    assert.deepEqual(more, []);
    assert.partialDeepStrictEqual(again, { onPhone: false, jid });
    assert.notEqual(first!.key, again!.key);
    assert.deepEqual(other.actions, []);
  },
  { actions: ['save-contact'] },
);

scenario(
  'who has no number to save, and a group, have no button for it',
  async (world) => {
    const page = await world.open();
    await page.resize(1300, 800);
    for (const chat of ['Clube do Balão', 'Contato sem nome']) {
      await openChat(page, chat);
      await page.click('button', chat);
      await page.find('region', /^Dados do/);
      await page.drawn();
      assert.deepEqual(await page.all('button', /(Salvar|Editar) contato/), []);
      await page.press('Escape');
      await page.gone('region', /^Dados do/);
    }
  },
);
