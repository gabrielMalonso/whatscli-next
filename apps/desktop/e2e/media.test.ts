import assert from 'node:assert/strict';
import {
  draft,
  inConversation,
  messageWith,
  openChat,
  position,
  search,
  seesMessage,
  staysAt,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const chat = 'Mostruário de Mensagens';

/** Goes to a photo by its caption. */
async function goTo(page: Page, caption: string): Promise<Element> {
  await search(page, caption);
  await page.click('option', new RegExp(caption));
  await inConversation(page, chat);
  await seesMessage(page, caption);
  return messageWith(page, caption);
}

/** The photo came, and WebKit could draw it. */
async function seesPhoto(page: Page, inside: Element): Promise<void> {
  // Not by its role: on screen it is part of the button that opens it.
  await until('the photo', () =>
    page.run(
      (inside) =>
        [
          ...(inside as HTMLElement).querySelectorAll<HTMLImageElement>(
            'img[alt="Foto"]',
          ),
        ].some(({ naturalWidth }) => naturalWidth > 0),
      inside as unknown,
    ),
  );
}

scenario(
  'photos come without moving what is read, open over the window, and are asked of the phone only on a click',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await page.resize(1200, 900);
    const photos = account.holdAnswersTo('download');
    const row = await goTo(page, 'Uma foto com');
    // The lower edge of its own row: what is above does not tell whether it grew.
    const key = await page.run(
      (row) => (row as HTMLElement).dataset.key!,
      row as unknown,
    );
    const place = (await position(page, key))!;
    photos();
    await seesPhoto(page, row);
    await staysAt(page, place);

    await page.click('button', 'Abrir a foto', row);
    const viewer = await page.find('dialog', 'Foto');
    await page.see('comprida o bastante', viewer);
    await seesPhoto(page, viewer);
    // The next one has no words, and the one after it has.
    await page.press('ArrowRight');
    await page.press('ArrowRight');
    await page.see('Só o celular ainda tem esta', viewer);
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    await staysAt(page, place);

    const lost = await goTo(page, 'Só o celular ainda tem esta');
    await page.see('Não está mais no servidor.', lost);
    assert.deepEqual(account.actions, []);
    await page.click('button', 'Pedir ao celular', lost);
    await seesPhoto(page, lost);
    assert.equal(account.actions.length, 1);
  },
  { actions: ['download'] },
);

scenario(
  'one voice message plays at a time, and stops with its chat',
  async (world) => {
    const page = await world.open();
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const [long, short] = await page.all('button', 'Tocar');
    const labels = () =>
      page.run(
        (long, short) =>
          [long, short].map((button) => (button as HTMLElement).ariaLabel),
        long as unknown,
        short as unknown,
      );
    await page.clickOn(long!);
    const [slider] = await page.all('slider', 'Posição no áudio');
    await until('the first seconds', () =>
      page.run(
        (slider) => (slider as HTMLInputElement).valueAsNumber > 0.5,
        slider as unknown,
      ),
    );

    await page.clickOn(short!);
    // As they are when the second one starts: waiting for both would hide that they overlap.
    const started = await until('the second one', async () => {
      const now = await labels();
      return now[1] === 'Pausar' && now;
    });
    assert.deepEqual(started, ['Tocar', 'Pausar']);
    await until('its end', async () => (await labels())[1] === 'Tocar');

    await page.clickOn(long!);
    await page.click('button', 'Velocidade 1×');
    await page.find('button', 'Velocidade 1.5×');
    assert.equal((await labels())[0], 'Pausar');
    await openChat(page, 'Clube do Balão');
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    // At once: later it would have ended by itself.
    assert.deepEqual(await page.all('button', 'Pausar'), []);
  },
);

scenario(
  'after a click a video obeys the space bar and the arrows, an audio the space bar, and the text box gets nothing',
  async (world) => {
    const page = await world.open();
    await openChat(page, chat);
    await page.find('button', 'Tocar o vídeo');
    // The last one is broken.
    const start = (await page.all('button', 'Tocar o vídeo')).at(-2)!;
    await page.clickOn(start);
    const video = await until('the video', () =>
      page.run(
        () => document.querySelector('video') as unknown as Element | null,
      ),
    );
    const now = () =>
      page.run((video) => {
        const { paused, currentTime } = video as HTMLVideoElement;
        return { paused, currentTime };
      }, video as unknown);
    const paused = (wanted: boolean) =>
      until(wanted ? 'the pause' : 'it playing', async () => {
        const { paused, currentTime } = await now();
        return paused === wanted && currentTime > 0;
      });
    const press = (key: string) => page.type(key).then(() => page.drawn());
    await paused(false);
    await press(' ');
    await paused(true);

    // What a click does on a Mac: the messages have the keyboard, and it stays with them.
    await page.run(() => {
      document.querySelector<HTMLElement>('.conversation .area')!.focus();
      addEventListener('mousedown', (event) => event.preventDefault());
    });
    await page.clickOn(video);
    await paused(false);
    await press(' ');
    await paused(true);
    const { currentTime } = await now();
    await page.press('ArrowRight');
    await until(
      '5 seconds more',
      async () => (await now()).currentTime === currentTime + 5,
    );
    await page.press('ArrowLeft');
    await until(
      '5 seconds less',
      async () => Math.abs((await now()).currentTime - currentTime) < 0.01,
    );

    await page.click('button', 'Tocar');
    await page.find('button', 'Pausar');
    await press(' ');
    await page.gone('button', 'Pausar');
    assert.equal(await draft(page), '');
  },
);
