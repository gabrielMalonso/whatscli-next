import assert from 'node:assert/strict';
import {
  draft,
  findChat,
  inConversation,
  delivered,
  wordsOf,
  goTo,
  openChat,
  position,
  seesLast,
} from './support/conversation.ts';
import { choose } from './support/files.ts';
import { giveMicrophone } from './support/microphone.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const group = 'Clube do Balão';
/** She writes in the group, and has no chat with the account. */
const violeta = '~Violeta do Trampolim';
const number = '12025550125@s.whatsapp.net';

const closed = (page: Page) => page.gone('dialog', /./);
const focused = (page: Page): Promise<string | null> =>
  page.run(() => document.activeElement?.textContent ?? null);

scenario(
  'the name and the picture of who wrote open who it is, and nobody is asked for by that',
  async (world) => {
    const [account] = world.accounts;
    await account.order('says lid9 Alguem tem uma escada?');
    await account.order('says 125 Tenho uma, de tres metros.');
    const page = await world.open();
    await page.resize(1300, 800);
    await openChat(page, group);
    await seesLast(page, 'Tenho uma');
    await page.click('button', violeta);
    let card = await page.find('dialog', violeta);
    await page.see('+1 202 555-0125', card);
    await page.find('button', 'Conversar', card);
    // The same click closes it, and so do Esc, another place and a scroll.
    await page.click('button', violeta);
    await closed(page);
    await page.click('button', `Foto de ${violeta}`);
    await page.find('dialog', violeta);
    await page.press('Escape');
    await closed(page);
    await page.click('button', violeta);
    await page.find('dialog', violeta);
    await page.click('textbox', 'Mensagem');
    await closed(page);
    await page.click('button', violeta);
    await page.find('dialog', violeta);
    await page.wheel((await page.find('region', 'Mensagens'))!, -50);
    await closed(page);
    await page.wheel((await page.find('region', 'Mensagens'))!, 50);
    // To drag over the name selects it.
    await page.dragOut(await page.find('button', violeta));
    assert.match(
      await page.run(() => String(getSelection())),
      /[a-z]/,
      'some of the name is selected',
    );
    assert.deepEqual(await page.all('dialog', violeta), []);
    await page.click('textbox', 'Mensagem');

    // With the keyboard: back to the name, and what is typed goes to the text box.
    await page.run(
      (name) => {
        name.focus();
      },
      await page.find('button', violeta),
    );
    await page.press('Enter');
    await page.find('dialog', violeta);
    await page.press('Tab');
    assert.equal((await focused(page))?.trim(), 'Conversar');
    await page.press('Escape');
    await closed(page);
    assert.equal(await focused(page), violeta);
    await page.type('oi');
    assert.equal(await draft(page), 'oi');

    // Nobody knows the number of a LID, so there is nowhere to begin.
    await page.click('button', 'Contato sem nome');
    card = await page.find('dialog', 'Contato sem nome');
    await page.see('Número desconhecido', card);
    assert.deepEqual(await page.all('button', 'Conversar', card), []);
    await page.click('button', 'Dados do contato', card);
    const panel = await page.find('region', 'Dados do contato');
    await page.see('Número desconhecido', panel);
    assert.deepEqual(await page.all('button', 'Voltar', panel), []);
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');
    await page.type('!');
    assert.equal(await draft(page), 'oi!');
    // Nobody was asked for, and nothing was done.
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a new chat is only there once something is sent, goes to the number, and stays one as the answer comes',
  async (world) => {
    const [account] = world.accounts;
    await account.order('says 125 Tenho uma escada.');
    const page = await world.open();
    await page.resize(1300, 800);
    await openChat(page, group);
    await seesLast(page, 'Tenho uma');
    const begin = async () => {
      await page.click('button', violeta);
      await page.click('button', 'Conversar');
      await page.find('region', violeta);
      await page.see('Diga oi');
    };
    await begin();
    assert.deepEqual(
      account.actions.map(({ command, phone }) => [command, phone]),
      [['resolve', '+12025550125']],
    );
    // To leave without a word leaves nothing.
    await openChat(page, group);
    assert.deepEqual(await page.all('option', new RegExp(violeta)), []);
    await begin();
    await page.type('Me empresta a escada?');
    await page.press('Enter');
    await seesLast(page, 'Me empresta a escada?');
    // It is the open one in the list too.
    const isOpen = async () =>
      page.run(
        (row) => row.ariaSelected === 'true',
        await findChat(page, new RegExp(`^${violeta}`)),
      );
    await until('its row, open', isOpen);
    // Before any answer, what was sent can be corrected and has a reaction.
    await delivered(page, 'Me empresta a escada?');
    await page.rightClick(await wordsOf(page, 'Me empresta a escada?'));
    await page.click('menuitem', 'Editar');
    await page.find('dialog', 'Editar mensagem');
    await page.type(' Hoje');
    await page.press('Enter');
    await seesLast(page, 'Me empresta a escada? Hoje');
    await page.rightClick(await wordsOf(page, 'Me empresta a escada?'));
    await page.click('menuitemradio', 'Reagir com 👍');
    await until('the reaction', () => page.sees('👍'));

    // One's own message is answered there too.
    await page.rightClick(await wordsOf(page, 'Me empresta a escada?'));
    await page.click('menuitem', 'Responder');
    await page.type('Ou depois');
    await page.press('Enter');
    await delivered(page, 'Ou depois');

    // The answer comes under the LID, and is of the same chat, which is read.
    await account.receive('Violeta', 'Claro, passa aqui');
    await seesLast(page, 'Claro, passa aqui');
    await until('one row, open', isOpen);
    await until('its mark', () => account.seen.length > 0);
    await page.type('valeu');
    await page.press('Enter');
    await seesLast(page, 'valeu');
    // What was left there before an answer is still there after it.
    await page.type('Passo de ');
    await openChat(page, group);
    await account.receive('Violeta', 'Combinado');
    await openChat(page, violeta);
    await seesLast(page, 'Combinado');
    await until('the draft', async () => (await draft(page)) === 'Passo de ');
    // Everything went to the number, and nothing to a LID that took nothing.
    assert.deepEqual(
      account.actions.map(({ command, jid }) => [command, jid]),
      [
        ['resolve', undefined],
        ['resolve', undefined],
        ['send', number],
        ['edit', number],
        ['react', number],
        ['send', number],
        ['send', number],
      ],
    );
  },
  { actions: ['resolve', 'send', 'edit', 'react'] },
);

scenario(
  'a file or a voice message can be the first one',
  async (world) => {
    const [account] = world.accounts;
    await account.order('says 125 Tenho uma escada.');
    const page = await world.open();
    await openChat(page, group);
    await seesLast(page, 'Tenho uma');
    await page.click('button', violeta);
    await page.click('button', 'Conversar');
    await page.find('region', violeta);
    await choose(page, 'Escolher: Documento', ['mapa.txt']);
    await page.click('button', 'Enviar');
    await delivered(page, 'mapa');
    await account.receive('Violeta', 'Recebi o mapa');
    await seesLast(page, 'Recebi o mapa');

    await openChat(page, group);
    await page.click('button', group);
    await page.click('button', '12 membros');
    await page.click('button', '+1 202 555-0124');
    await page.click('button', 'Conversar');
    await page.find('region', '+1 202 555-0124');
    await giveMicrophone(page);
    await page.click('button', 'Gravar áudio');
    await page.see('0:01');
    await page.click('button', 'Enviar');
    await delivered(page);
    assert.deepEqual(
      account.actions.map(({ command, jid, kind }) => [command, jid, kind]),
      [
        ['resolve', undefined, undefined],
        ['send-media', number, 'document'],
        ['resolve', undefined, undefined],
        ['send-media', '12025550124@s.whatsapp.net', 'audio'],
      ],
    );
  },
  { actions: ['resolve', 'send-media'] },
);

scenario(
  'a number that is not confirmed opens nothing, nor does an answer that comes late',
  async (world) => {
    const [account] = world.accounts;
    await account.order('says 125 Tenho uma escada.');
    const page = await world.open();
    await page.resize(480, 640);
    await openChat(page, group);
    await seesLast(page, 'Tenho uma');
    await account.order('refuse');
    await page.click('button', violeta);
    await page.click('button', 'Conversar');
    await page.see('O WhatsApp não confirmou este número.');
    await account.order('offline');
    await page.see('sem conexão com o WhatsApp');
    await page.click('button', 'Conversar');
    await page.see('Sem conexão com o WhatsApp.');
    assert.equal(account.actions.length, 1);
    await account.order('online');
    await account.order('older');
    await until('the connection', async () =>
      page.sees('sem conexão com o WhatsApp').then((is) => !is),
    );
    await page.press('Escape');
    await page.click('button', violeta);
    await page.click('button', 'Conversar');
    await page.see('Esta conta precisa ser atualizada.');
    await page.press('Escape');

    // Closed before the answer.
    await account.order('normal');
    const release = account.holdAnswersTo('resolve');
    await page.click('button', violeta);
    await page.click('button', 'Conversar');
    await until('the question', () => account.actions.length === 3);
    await page.press('Escape');
    await closed(page);
    release();
    await until('the answer', () => account.pending.length === 0);
    await page.drawn();
    await inConversation(page, group);
    // The member's panel starts one in the same way.
    await page.click('button', group);
    await page.click('button', '12 membros');
    await page.click('button', '+1 202 555-0124');
    await page.click('button', 'Conversar');
    await page.find('region', '+1 202 555-0124');
    await page.type('Oi');
    assert.equal(await draft(page), 'Oi');
    assert.equal(account.actions.length, 4);
  },
  { actions: ['resolve'] },
);

scenario(
  'a shared contact begins a chat only with the number that is clicked, once confirmed',
  async (world) => {
    const [account] = world.accounts;
    const page = await world.open();
    const showcase = 'Mostruário de Mensagens';
    const toCards = async () => {
      await goTo(page, showcase, 'Resposta ao convite');
      // The search does not find them.
      await page.run(() => {
        const cards = [...document.querySelectorAll('.contacts')];
        cards.at(-1)!.scrollIntoView({ block: 'center' });
      });
    };
    await toCards();
    await page.click('button', 'Ver mais 2');
    await page.see('Portaria do Castelo');
    // Without its country a number begins nothing, unless the card completes it.
    await page.find('button', 'Conversar: +1 202 555-0197');
    assert.deepEqual(await page.all('button', 'Conversar: 555-0195'), []);
    await page.click('button', 'Ver menos');
    await page.gone('button', 'Conversar: +1 202 555 0196');
    await page.click('button', 'Ver mais 2');

    // Who it is, by the name in the card. Nobody was asked for until here.
    await page.click('button', 'Capitã Pipoca');
    const card = await page.find('dialog', 'Capitã Pipoca');
    await page.see('+1 202 555-0196', card);
    await page.press('Escape');
    await closed(page);
    // What is typed with the name in focus goes to the text box.
    await page.run(
      (name) => {
        name.focus();
      },
      await page.find('button', 'Capitã Pipoca'),
    );
    await page.type('Só');
    assert.equal(await draft(page), 'Só');
    assert.deepEqual(account.actions, []);

    await account.order('refuse');
    await page.click('button', 'Conversar: +1 202 555 0196');
    await page.see('O WhatsApp não confirmou este número.');
    await inConversation(page, showcase);
    await account.order('normal');
    // Who goes on writing here is not taken away by a late answer.
    const release = account.holdAnswersTo('resolve');
    await page.click('button', 'Conversar: +1 202 555 0196');
    await until('the question', () => account.actions.length === 2);
    await page.click('textbox', 'Mensagem');
    await page.type(' um');
    release();
    await until('the answer', () => account.pending.length === 0);
    await page.drawn();
    await inConversation(page, showcase);
    await page.type(' minuto');
    assert.equal(await draft(page), 'Só um minuto');
    await page.click('button', 'Conversar: +1 202 555 0196');
    await page.see('Diga oi');
    await page.type('Oi, capitã');
    await page.press('Enter');
    await delivered(page, 'Oi, capitã');
    assert.deepEqual(
      account.actions.map(({ command, phone, jid }) => [command, phone ?? jid]),
      [
        ['resolve', '+12025550196'],
        ['resolve', '+12025550196'],
        ['resolve', '+12025550196'],
        ['send', '12025550196@s.whatsapp.net'],
      ],
    );
    // Now there is one, which opens without a question.
    await toCards();
    await page.click('button', 'Ver mais 2');
    await page.click('button', 'Conversar: +1 202 555 0196');
    await page.gone('region', showcase);
    await until('its messages', () => position(page));
    await seesLast(page, 'Oi, capitã');
    assert.equal(account.actions.length, 4);
  },
  { actions: ['resolve', 'send'] },
);

scenario(
  'a number and a link of WhatsApp in a message say whose they are, and a text comes to an empty box alone',
  async (world) => {
    const [account] = world.accounts;
    const page = await world.open();
    await openChat(page, 'Dona Marmota');
    const link = 'https://wa.me/12025550188?text=Quero%20a%20escada';
    await account.receive(
      'Dona Marmota',
      `A escada: +1 (202) 555-0177 ou ${link}`,
    );
    await seesLast(page, 'A escada:');
    await page.click('button', '+1 (202) 555-0177');
    let card = await page.find('dialog', '+1 202 555-0177');
    await page.find('button', 'Conversar', card);
    await page.press('Escape');
    await closed(page);

    await page.click('button', link);
    card = await page.find('dialog', '+1 202 555-0188');
    // Until here nobody was asked, and no browser opened.
    assert.deepEqual(account.actions, []);
    assert.deepEqual(world.opened, []);
    await page.click('button', 'Conversar', card);
    await page.find('region', '+1 202 555-0188');
    await until(
      'the text',
      async () => (await draft(page)) === 'Quero a escada',
    );

    // What is written there stays, and the text of the link does not come.
    await page.type(' azul');
    await openChat(page, 'Dona Marmota');
    await page.click('button', link);
    await page.click('button', 'Conversar');
    await page.find('region', '+1 202 555-0188');
    await page.see('já há um rascunho aqui');
    assert.equal(await draft(page), 'Quero a escada azul');

    // The preview of such a link says the same, and is no page to open.
    await openChat(page, 'Dona Marmota');
    await account.receive('Dona Marmota', 'https://wa.me/12025550199?text=Oi');
    await page.click('link', /^Conversa inventada/);
    card = await page.find('dialog', '+1 202 555-0199');
    await page.find('button', 'Conversar', card);
    assert.deepEqual(world.opened, []);
    assert.deepEqual(
      account.actions.map(({ command, phone }) => [command, phone]),
      [
        ['resolve', '+12025550188'],
        ['resolve', '+12025550188'],
      ],
    );
  },
  { actions: ['resolve'] },
);
