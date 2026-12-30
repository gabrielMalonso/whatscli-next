import assert from 'node:assert/strict';
import { goTo, openChat, seesLast } from './support/conversation.ts';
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

scenario(
  'who wrote in a group and a member are saved too, once WhatsApp confirms the number',
  async (world) => {
    const [account] = world.accounts;
    const violeta = '~Violeta do Trampolim';
    const group = 'Clube do Balão';
    await account.order('says lid9 Alguem tem uma escada?');
    await account.order('says 125 Tenho uma escada.');
    const page = await world.open();
    await page.resize(1300, 800);
    await openChat(page, group);
    await seesLast(page, 'Tenho uma');

    // Without a number there is nothing to save.
    await page.click('button', 'Contato sem nome');
    let card = await page.find('dialog', 'Contato sem nome');
    await page.see('Número desconhecido', card);
    assert.deepEqual(await page.all('button', 'Salvar contato', card), []);
    await page.press('Escape');
    await page.gone('dialog', /./);

    // To open the window asks WhatsApp nothing about her, and to leave gives the keyboard back
    // to the name that it was opened from.
    await page.run(
      (name) => {
        name.focus();
      },
      await page.find('button', violeta),
    );
    await page.press('Enter');
    await page.find('dialog', violeta);
    // After "Conversar" and the number to copy.
    for (let turn = 0; turn < 3; turn++) await page.press('Tab');
    await page.press('Enter');
    await page.find('dialog', 'Salvar contato');
    await shows(page, 'Violeta', 'do Trampolim', true);
    assert.deepEqual(account.actions, []);
    await page.press('Escape');
    await page.gone('dialog', /./);
    assert.equal(
      await page.run(() => document.activeElement?.textContent),
      violeta,
    );

    // Not confirmed, nothing is saved.
    const asked = () =>
      account.actions.map(({ command, phone, jid }) => [command, phone ?? jid]);
    const her = '12025550125@s.whatsapp.net';
    await page.press('Enter');
    card = await page.find('dialog', violeta);
    await page.click('button', 'Salvar contato', card);
    await page.find('dialog', 'Salvar contato');
    await account.order('refuse');
    await page.press('Enter');
    await page.see('O WhatsApp não confirmou este número.');
    await shows(page, 'Violeta', 'do Trampolim', true);
    const refused = [
      ['save-contact', her],
      ['resolve', '+12025550125'],
    ];
    assert.deepEqual(asked(), refused);
    await account.order('normal');
    await page.press('Enter');
    await page.see('Contato salvo');
    await page.gone('dialog', /./);
    assert.deepEqual(asked(), [...refused, ...refused, ['save-contact', her]]);
    // The name is no longer only what she says of herself, and the card has nothing to save.
    await page.gone('button', violeta);
    await page.click('button', 'Violeta do Trampolim');
    card = await page.find('dialog', 'Violeta do Trampolim');
    assert.deepEqual(await page.all('button', 'Salvar contato', card), []);
    await page.click('button', 'Dados do contato', card);
    await page.find('button', 'Editar contato');
    await page.press('Escape');

    // A member, from the panel of the group, where the new name shows at once.
    await page.click('button', group);
    await page.click('button', '12 membros');
    await page.click('button', '+1 202 555-0124');
    await page.click('button', 'Salvar contato');
    await page.find('dialog', 'Salvar contato');
    await shows(page, '', '', true);
    await page.type('Vizinho');
    await page.press('Enter');
    await page.gone('dialog', /./);
    await page.find('button', 'Editar contato');
    await page.see('Vizinho', await page.find('region', 'Dados do contato'));
    await page.click('button', 'Voltar');
    await page.find('button', 'Vizinho');
    await page.press('Escape');

    // Who came in the card of a shared contact begins with the name that it says.
    await goTo(page, 'Mostruário de Mensagens', 'Resposta ao convite');
    await page.run(() => {
      const cards = [...document.querySelectorAll('.contacts')];
      cards.at(-1)!.scrollIntoView({ block: 'center' });
    });
    await page.click('button', 'Ver mais 2');
    await page.click('button', 'Capitã Pipoca');
    card = await page.find('dialog', 'Capitã Pipoca');
    const before = asked().length;
    await page.click('button', 'Salvar contato', card);
    await page.find('dialog', 'Salvar contato');
    await shows(page, 'Capitã', 'Pipoca', true);
    assert.equal(asked().length, before);
    await page.press('Escape');
    await page.gone('dialog', /./);

    // A number in a message, which nobody was asked about until "Salvar".
    await openChat(page, 'Dona Marmota');
    await account.receive('Dona Marmota', 'A escada: +1 (202) 555-0177');
    await seesLast(page, 'A escada:');
    await page.click('button', '+1 (202) 555-0177');
    card = await page.find('dialog', '+1 202 555-0177');
    await page.click('button', 'Salvar contato', card);
    const window = await page.find('dialog', 'Salvar contato');
    await page.see('+1 202 555-0177', window);
    await shows(page, '', '', true);
    assert.equal(asked().length, before);
    await page.type('Escada');
    await page.press('Enter');
    await page.gone('dialog', /./);
    await page.see('Contato salvo');
    const number = '12025550177@s.whatsapp.net';
    assert.deepEqual(asked().slice(before), [
      ['save-contact', number],
      ['resolve', '+12025550177'],
      ['save-contact', number],
    ]);
    await page.click('button', '+1 (202) 555-0177');
    await page.find('dialog', 'Escada');
  },
  { actions: ['save-contact', 'resolve'] },
);
