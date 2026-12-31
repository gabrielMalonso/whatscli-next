import assert from 'node:assert/strict';
import {
  delivered,
  draft,
  messageWith,
  openChat,
  seesLast,
  wordsOf,
} from './support/conversation.ts';
import { choose } from './support/files.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const group = '120363000000001000@g.us';
const general = '12025550107@s.whatsapp.net';
const baroness = '12025550102@s.whatsapp.net';
/** The group names this one by a LID. */
const pipa = '9000100022@lid';

const holds = (page: Page, whole: string) =>
  until(`"${whole}"`, async () => (await draft(page)) === whole);
/** The names in the text box that will mention someone. */
const marked = (page: Page): Promise<string[]> =>
  page.run(() =>
    Array.from(
      document.querySelectorAll('.composer mark, .editing mark'),
      (mark) => mark.textContent,
    ),
  );
const chosen = (page: Page): Promise<string | null> =>
  page.run(() => {
    const now = document.activeElement!.getAttribute('aria-activedescendant');
    return now && document.querySelector(`#${now} bdi`)!.textContent;
  });

scenario(
  'the people chosen with the keyboard are the ones that the message mentions',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.type('Oi, @');
    await page.find('listbox', 'Mencionar');
    // Without accents and case; one who only gave a name has the "~", and the number beside it.
    await page.type('VERM');
    await until('her', async () => /^~Pipa/.test((await chosen(page)) ?? ''));
    await page.press('Enter');
    await holds(page, 'Oi, @~Pipa Vermelha ');
    await page.gone('listbox', 'Mencionar');
    // The arrows go around, and Tab takes one too.
    await page.type('e @');
    await until('the first', async () =>
      /Astronauta/.test((await chosen(page)) ?? ''),
    );
    await page.press('ArrowDown');
    await until('the next', async () =>
      /Baronesa/.test((await chosen(page)) ?? ''),
    );
    await page.press('Tab');
    await holds(page, 'Oi, @~Pipa Vermelha e @Baronesa Abacate ');
    // One Backspace takes the space, and the next one the whole name.
    await page.press('Backspace');
    await page.press('Backspace');
    await holds(page, 'Oi, @~Pipa Vermelha e ');
    // Another list begins at its first one, wherever the last one ended.
    await page.type('@');
    await until('the first', async () =>
      /Astronauta/.test((await chosen(page)) ?? ''),
    );
    await page.press('Backspace');
    await page.press('Shift', 'Enter');
    await page.type('@general');
    await page.press('Enter');
    await until('two names', async () => (await marked(page)).length === 2);

    // They stay with the text in another chat.
    await openChat(page, 'Capitão Cenoura');
    // Nobody else is there to be mentioned.
    await page.type('@ba');
    assert.deepEqual(await marked(page), []);
    await openChat(page, 'Clube do Balão');
    await until('two names', async () => (await marked(page)).length === 2);
    assert.deepEqual(account.actions, []);
    await page.press('Enter');
    await delivered(page, 'General Jujuba');
    const row = await messageWith(page, '@General Jujuba');
    await page.see('Oi, @~Pipa Vermelha e @General Jujuba', row);
    assert.deepEqual(
      account.actions.map(({ jid, text }) => [jid, text]),
      [
        [
          group,
          {
            text: 'Oi, @9000100022 e \n@12025550107',
            mentions: [pipa, general],
          },
        ],
      ],
    );

    // An edit goes on with them, and can mention one more.
    await page.rightClick(await wordsOf(page, '@General Jujuba'));
    await page.click('menuitem', 'Editar');
    const window = await page.find('dialog', 'Editar mensagem');
    assert.deepEqual(await marked(page), [
      '@~Pipa Vermelha',
      '@General Jujuba',
    ]);
    await page.type(' e @bar');
    await page.find('listbox', 'Mencionar', window);
    // Esc closes the list, and not the window with what was written in it.
    await page.press('Escape');
    await page.gone('listbox', 'Mencionar');
    await page.press('Backspace');
    await page.press('Backspace');
    await page.press('Backspace');
    await page.press('Backspace');
    await page.type('@bar');
    await page.press('Enter');
    await until('three names', async () => (await marked(page)).length === 3);
    await page.press('Enter');
    await page.gone('dialog', 'Editar mensagem');
    await seesLast(page, '@General Jujuba e @Baronesa Abacate');
    const { command, text } = account.actions.at(-1)!;
    assert.deepEqual(
      [command, text],
      [
        'edit',
        {
          text: 'Oi, @9000100022 e \n@12025550107 e @12025550102',
          mentions: [pipa, general, baroness],
        },
      ],
    );
  },
  { actions: ['send', 'edit'] },
);

scenario(
  'without a list Enter sends, and a text that comes back still mentions',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const sent = () => account.actions.map(({ text }) => text);
    const words = { text: '@12025550102 vem?', mentions: [baroness] };
    await openChat(page, 'Clube do Balão');
    // WhatsApp takes long to say who is there.
    const answer = account.holdAnswersTo('group');
    await page.type('@bar');
    await page.press('Enter');
    await seesLast(page, '@bar');
    answer();
    // Esc leaves the letters as they are, also with more of them.
    await page.type('@bar');
    await page.find('listbox', 'Mencionar');
    await page.press('Escape');
    await page.gone('listbox', 'Mencionar');
    await page.type('o');
    await page.press('Enter');
    // It is drawn before it is asked for.
    await delivered(page, '@baro');
    assert.deepEqual(sent(), ['@bar', '@baro']);

    await page.type('@bar');
    const list = await page.find('listbox', 'Mencionar');
    await page.click('option', /^Baronesa/, list);
    await page.type('vem?');
    // A runtime from before mentions: nothing leaves, and nothing is lost.
    await account.order('older');
    await page.press('Enter');
    await page.see(
      'esta conta precisa ser atualizada para enviar esta menção.',
    );
    await holds(page, '@Baronesa Abacate vem?');
    assert.deepEqual(await marked(page), ['@Baronesa Abacate']);
    // Without a connection it waits, and leaves whole.
    await account.order('normal');
    await account.order('offline');
    await page.see('Esta conta está sem conexão com o WhatsApp.');
    await page.press('Enter');
    await seesLast(page, 'vem?');
    await account.order('online');
    await delivered(page, 'vem?');
    assert.deepEqual(sent().slice(2), [words, words]);

    // The caption of a photo, in the same box.
    await choose(page, 'Escolher: Fotos e vídeos', ['ilha.png']);
    await page.find('button', 'Tirar ilha.png');
    await page.click('textbox', 'Mensagem');
    await page.type('@bar');
    await page.find('listbox', 'Mencionar');
    await page.press('Enter');
    await page.type('olha');
    await page.press('Enter');
    await delivered(page, 'olha');
    const photo = account.actions.at(-1)!;
    assert.deepEqual(
      [photo.command, photo.caption],
      ['send-media', { text: '@12025550102 olha', mentions: [baroness] }],
    );
  },
  { actions: ['send', 'send-media'] },
);

scenario(
  'who was mentioned before the app closed is mentioned once it is sent',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    const mention = async (letters: string) => {
      await page.type(letters);
      await page.find('listbox', 'Mencionar');
      await page.press('Enter');
    };
    await openChat(page, 'Clube do Balão');
    await mention('@bar');
    await page.type('vem?');
    await account.order('offline');
    await page.see('Esta conta está sem conexão com o WhatsApp.');
    await page.press('Enter');
    await seesLast(page, 'vem?');
    await mention('E @verm');
    await until('the text on the disk', () =>
      world.drafts.text.includes('E @~Pipa Vermelha'),
    );

    const again = await world.reopen();
    await account.order('online');
    await openChat(again, 'Clube do Balão');
    await holds(again, '@Baronesa Abacate vem?\nE @~Pipa Vermelha ');
    assert.deepEqual(await marked(again), [
      '@Baronesa Abacate',
      '@~Pipa Vermelha',
    ]);
    assert.deepEqual(account.actions, []);
    await again.press('Enter');
    await delivered(again, 'vem?');
    assert.deepEqual(
      account.actions.map(({ text }) => text),
      [
        {
          text: '@12025550102 vem?\nE @9000100022',
          mentions: [baroness, pipa],
        },
      ],
    );
  },
  { actions: ['send'] },
);

scenario(
  'everyone in a group is mentioned only by who chooses them',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Clube do Balão');
    await page.type('@');
    const list = await page.find('listbox', 'Mencionar');
    await page.find('option', 'todos avisa 11 pessoas', list);
    // They are the first of the list, and an Enter takes the first person.
    await until('a person', async () =>
      /Astronauta/.test((await chosen(page)) ?? ''),
    );
    await page.press('ArrowUp');
    await until('everyone', async () => (await chosen(page)) === 'todos');
    await page.press('Enter');
    await holds(page, '@todos ');
    assert.deepEqual(await marked(page), ['@todos']);
    await page.type('ensaio às 18h');
    await page.press('Enter');
    await delivered(page, '@todos ensaio às 18h');
    assert.deepEqual(
      account.actions.map(({ text }) => text),
      [{ text: '@all ensaio às 18h', mentionsEveryone: true }],
    );
    // WhatsApp has no such mention in an edit.
    await page.rightClick(await wordsOf(page, 'ensaio às 18h'));
    await page.click('menuitem', 'Editar');
    const window = await page.find('dialog', 'Editar mensagem');
    assert.deepEqual(await marked(page), []);
    await page.type(' @');
    await page.find('listbox', 'Mencionar', window);
    assert.deepEqual(await page.all('option', /^todos/), []);
  },
  { actions: ['send'] },
);
