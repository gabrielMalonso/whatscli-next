import assert from 'node:assert/strict';
import {
  draft,
  goTo,
  openChat,
  placeOf,
  staysAt,
} from './support/conversation.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const chat = 'Mostruário de Mensagens';

/** The photo came, and WebKit could draw it. */
async function seesPhoto(page: Page, inside: Element): Promise<void> {
  // Not by its role: on screen it is part of the button that opens it.
  await until('the photo', () =>
    page.run(
      (inside) =>
        [...inside.querySelectorAll<HTMLImageElement>('img[alt="Foto"]')].some(
          ({ naturalWidth }) => naturalWidth > 0,
        ),
      inside,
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
    const row = await goTo(page, chat, 'Uma foto com');
    // The lower edge of its own row: what is above does not tell whether it grew.
    const place = (await placeOf(page, row))!;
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
    // Closed while it still grows: nothing stays over the conversation, nor hidden in it.
    await page.click('button', 'Abrir a foto', row);
    await page.press('Escape');
    await until('only the conversation', () =>
      page.run(
        () =>
          !document.querySelector('.viewer, .photo-leaves') &&
          [...document.querySelectorAll<HTMLElement>('.area .photo img')].every(
            ({ style }) => !style.visibility,
          ),
      ),
    );
    await seesPhoto(page, row);
    await staysAt(page, place);

    const lost = await goTo(page, chat, 'Só o celular ainda tem esta');
    await page.see('Não está mais no servidor.', lost);
    assert.deepEqual(account.actions, []);
    await page.click('button', 'Pedir ao celular', lost);
    await seesPhoto(page, lost);
    assert.equal(account.actions.length, 1);
  },
  { actions: ['download'] },
);

scenario(
  'an open photo is enlarged and dragged without closing, and Esc takes it back before it closes',
  async (world) => {
    const page = await world.open();
    await page.resize(1200, 900);
    const row = await goTo(page, chat, 'Uma foto com');
    await page.click('button', 'Abrir a foto', row);
    await seesPhoto(page, await page.find('dialog', 'Foto'));
    /** Where it is drawn, once it stopped, and the room it has. */
    const still = async () => {
      const now = () =>
        page.run(() => {
          const photo = document.querySelector('.viewer figure > img')!;
          const [box, room] = [photo, photo.parentElement!].map((element) => {
            const { left, right, top, bottom } =
              element.getBoundingClientRect();
            return { left, right, top, bottom, width: right - left };
          });
          return { box: box!, room: room! };
        });
      let before = '';
      return until('the photo to stop', async () => {
        await page.drawn();
        const place = await now();
        const stopped = JSON.stringify(place) === before;
        before = JSON.stringify(place);
        return stopped && place;
      });
    };
    const fits = (await still()).box;
    /** What part of the photo is there, from its left edge. */
    const under = ({ left, width }: typeof fits, x: number) =>
      (x - left) / width;
    const x = Math.round(fits.left + fits.width / 4);
    const y = Math.round((fits.top + fits.bottom) / 2);

    // By hand: the wheel of the driver does not say which keys are down.
    await page.run(
      (clientX, clientY) =>
        document.querySelector('.viewer figure > img')!.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: -100,
            ctrlKey: true,
            clientX,
            clientY,
            bubbles: true,
            cancelable: true,
          }),
        ),
      x,
      y,
    );
    const turned = (await still()).box;
    assert.ok(turned.width > fits.width * 1.1, JSON.stringify(turned));
    assert.ok(Math.abs(under(turned, x) - under(fits, x)) < 0.01);
    await page.press('Control', '0');
    assert.deepEqual((await still()).box, fits);

    // The same with the buttons, which say how large it is.
    const bar = await page.find('group', 'Zoom');
    await page.click('button', 'Aumentar', bar);
    assert.ok((await still()).box.width > fits.width * 1.2);
    await page.click('button', '125%', bar);
    assert.deepEqual((await still()).box, fits);
    await page.find('button', '100%', bar);

    await page.clickAt(x, y, 2);
    assert.ok((await still()).box.width > fits.width * 2);
    // From under the bar, as far as it goes.
    await page.point({ x, y: 30 }, 'down');
    await page.point({ x: 1190, y: 890 });
    await page.point({ x: 1190, y: 890 }, 'up');
    const { box, room } = await still();
    assert.ok(Math.abs(box.left - room.left) < 1, JSON.stringify(box));

    // On a Mac, a click on the bar comes only later: a drag that ends there is none either.
    const onMac = (on: boolean) =>
      page.run(
        (on) => document.documentElement.classList.toggle('window-buttons', on),
        on,
      );
    await onMac(true);
    await page.point({ x, y }, 'down');
    await page.point({ x, y: 30 });
    await page.point({ x, y: 30 }, 'up');
    await page.run(() => {
      setTimeout(() => (document.body.dataset.later = 'yes'), 400);
    });
    await until('what comes after that click', () =>
      page.run(() => document.body.dataset.later === 'yes'),
    );
    await onMac(false);

    await page.press('Escape');
    assert.deepEqual((await still()).box, fits);
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
  },
);

scenario(
  'each two clicks on an open photo enlarge it or take it back, and only its words can be selected',
  async (world) => {
    const page = await world.open();
    await page.resize(1200, 900);
    const row = await goTo(page, chat, 'Uma foto com');
    await seesPhoto(page, row);
    const percent = () =>
      page.run(() => document.querySelector('.viewer .percent')?.textContent);
    const selected = () => page.run(() => getSelection()!.toString().trim());

    // The one that opens it is not one of the two.
    const small = await page.find('button', 'Abrir a foto', row);
    const { x, y } = await page.run((small) => {
      const { left, top, width, height } = small.getBoundingClientRect();
      return {
        x: Math.round(left + width / 2),
        y: Math.round(top + height / 2),
      };
    }, small);
    await page.clickAt(x, y, 2);
    await page.find('dialog', 'Foto');
    assert.equal(await percent(), '100%');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    await page.clickAt(x, y, 3);
    const viewer = await page.find('dialog', 'Foto');
    assert.equal(await percent(), '250%');
    await page.press('Escape');
    assert.equal(await percent(), '100%');

    await page.clickAt(600, 400, 4);
    assert.equal(await percent(), '100%');
    await page.clickAt(600, 400, 3);
    assert.equal(await percent(), '250%');
    await page.press('Escape');

    // A hand that shakes, also on the way back, where the photo follows it.
    await page.clickAt(600, 300, 2, 6);
    assert.equal(await percent(), '250%');
    await page.clickAt(600, 500, 2, 6);
    assert.equal(await percent(), '100%');

    // A drag from beside the photo down to the row of the others, over its words.
    await page.point({ x: 100, y: 400 }, 'down');
    await page.point({ x: 600, y: 600 });
    await page.point({ x: 1100, y: 850 }, 'up');
    assert.equal(await selected(), '');

    await page.press('Control', 'a');
    const words = await selected();
    assert.match(words, /^Uma foto com legenda/);
    assert.ok(await page.sees(words.replace(/\s+/g, ' '), viewer));
    assert.doesNotMatch(words, /100%/);
  },
);

scenario(
  'a photo sent as a document opens with the others, and what is around it goes while the mouse rests',
  async (world) => {
    const page = await world.open();
    await page.resize(1200, 900);
    const row = await goTo(page, chat, 'O farol de chocolate');
    await page.click('button', /^Abrir Planta do farol\.jpg/, row);
    const viewer = await page.find('dialog', 'Foto');
    await page.see('Planta do farol.jpg', viewer);
    await seesPhoto(page, viewer);
    // It is the newest one.
    const others = await page.find('group', 'Fotos e vídeos', viewer);
    const current = () =>
      page.run(
        (others) =>
          [...others.children]
            .reverse()
            .findIndex((one) => one.getAttribute('aria-current') === 'true'),
        others,
      );
    assert.equal(await current(), 0);
    // Before it there is a video, from which the arrows go on.
    await page.press('ArrowLeft');
    await page.find('dialog', 'Vídeo');
    assert.equal(await current(), 1);
    await page.click('button', /^Foto, /, others);
    await page.find('dialog', 'Foto');
    await page.see('Uma foto com', viewer);
    await seesPhoto(page, viewer);

    const isSeen = () =>
      page.run(
        () => getComputedStyle(document.querySelector('.viewer .bar')!).opacity,
      );
    await page.point({ x: 600, y: 300 });
    await until('it to go', async () => (await isSeen()) === '0');
    await page.point({ x: 610, y: 300 });
    await until('it to come back', async () => (await isSeen()) === '1');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
  },
);

scenario(
  'one voice message plays at a time, and goes on out of its chat until it is closed',
  async (world) => {
    const page = await world.open();
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const [long, short] = await page.all('button', 'Tocar');
    // Their colors say the same.
    await page.find('group', 'Mensagem de voz, não ouvida');
    await page.find('group', 'Mensagem de voz, ouvida');
    const labels = () =>
      page.run(
        (long, short) => [long, short].map((button) => button.ariaLabel),
        long!,
        short!,
      );
    await page.clickOn(long!);
    const [slider] = await page.all('slider', 'Posição no áudio');
    await until('the first seconds', () =>
      page.run(
        (slider) => (slider as HTMLInputElement).valueAsNumber > 0.5,
        slider,
      ),
    );

    // It plays: it is heard, also before its end.
    assert.deepEqual(
      await page.all('group', 'Mensagem de voz, não ouvida'),
      [],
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
    const reached = (slider: Element, time: number) =>
      page.run(
        (slider, time) => (slider as HTMLInputElement).valueAsNumber >= time,
        slider,
        time,
      );
    await until('more than a second', () => reached(slider!, 1.5));
    assert.deepEqual(await page.all('group', 'Tocando'), []);
    const inPlace = () =>
      page.run(() => {
        const [list, pane] = ['.list', '.reading-pane'].map((part) =>
          document.querySelector(part)!.getBoundingClientRect(),
        );
        return list!.right <= pane!.left && pane!.right === innerWidth;
      });
    assert.ok(await inPlace());
    await openChat(page, 'Clube do Balão');
    const line = await page.find('group', 'Tocando');
    assert.ok(await inPlace());
    await page.click('button', 'Pausar', line);
    await page.click('button', 'Tocar', line);
    await page.click('button', 'Pausar', line);
    // Nothing behind the window of the settings can be reached, so the line is in it.
    await page.press('Control', ',');
    const settings = await page.find('dialog', 'Configurações');
    const inside = await page.find('group', 'Tocando', settings);
    await page.click('button', 'Tocar', inside);
    await page.click('button', 'Pausar', inside);
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    await page.click(
      'button',
      /^Ir para a mensagem/,
      await page.find('group', 'Tocando'),
    );
    await page.gone('group', 'Tocando');
    await openChat(page, 'Clube do Balão');
    await page.click('button', 'Fechar', await page.find('group', 'Tocando'));
    await page.gone('group', 'Tocando');
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    assert.deepEqual(await page.all('button', 'Pausar'), []);
    // It goes on from where it was left.
    const [again] = await page.all('slider', 'Posição no áudio');
    assert.ok(await reached(again!, 1.5));
    await page.click('button', 'Tocar');
    await page.find('button', /^Velocidade/);
    assert.ok(await reached(again!, 1.5));
  },
);

scenario(
  'a drag to the end of a voice message leaves the next one at its start',
  async (world) => {
    const page = await world.open();
    await openChat(page, chat);
    await page.find('button', 'Tocar');
    const short = (await page.all('button', 'Tocar'))[1]!;
    // The short one lasts 3 seconds: at the length of the long one it would have ended.
    const [track] = await page.run(() => [
      ...document.querySelectorAll('.track'),
    ]);
    await page.dragOut(track!);
    assert.equal(await page.run((button) => button.ariaLabel, short), 'Pausar');
  },
);

scenario(
  'the space bar is of the video that a click opened, and then of an audio, and the text box gets nothing',
  async (world) => {
    const page = await world.open();
    // Room for the video and the audio below it at once.
    await page.resize(960, 850);
    await openChat(page, chat);
    await page.find('button', 'Tocar o vídeo');
    // The last one is broken, and this one plays also without a decoder of H.264.
    const start = (await page.all('button', 'Tocar o vídeo')).at(-2)!;
    // What a click does on a Mac: the messages have the keyboard, and it stays with them.
    const toMessages = () =>
      page.run(() =>
        document.querySelector<HTMLElement>('.conversation .area')!.focus(),
      );
    await page.run(() =>
      addEventListener('mousedown', (event) => event.preventDefault()),
    );
    await toMessages();
    await page.clickOn(start);
    // Looked for each time: the app takes it away when the player refuses it.
    const paused = (wanted: boolean) =>
      until(wanted ? 'the pause' : 'it playing', () =>
        page.run((wanted) => {
          const video =
            document.querySelector<HTMLVideoElement>('.viewer video');
          return video?.paused === wanted && video.currentTime > 0;
        }, wanted),
      );
    const press = (key: string) => page.type(key).then(() => page.drawn());
    await paused(false);
    await press(' ');
    await paused(true);
    await press(' ');
    await paused(false);
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');

    await toMessages();
    await page.click('button', 'Tocar');
    await page.find('button', 'Pausar');
    await press(' ');
    await page.gone('button', 'Pausar');
    assert.equal(await draft(page), '');
  },
);

/** The message that something is in. */
const rowOf = (page: Page, inside: Element): Promise<Element> =>
  page.run((inside) => inside.closest('[data-key]')!, inside);

scenario(
  'a video that does not say its size takes that of its file where it opens, and its message keeps its own',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 700);
    await openChat(page, chat);
    await page.find('button', 'Tocar o vídeo');
    // The same one as above, a video message.
    const start = (await page.all('button', 'Tocar o vídeo')).at(-2)!;
    const row = await rowOf(page, start);
    const shape = (of: string) =>
      page.run((of) => {
        const { clientWidth, clientHeight } = document.querySelector(of)!;
        return clientWidth / clientHeight;
      }, of);
    const key = await page.run((row) => CSS.escape(row.dataset.key!), row);
    const small = `.area [data-key="${key}"] .video`;
    const before = await shape(small);
    assert.equal(Math.round(before * 100), 100);
    await page.clickOn(start);
    // The click brought it whole on screen: from here on nothing moves.
    const place = await placeOf(page, row);
    const file = await until('its size', () =>
      page.run(() => {
        const video = document.querySelector<HTMLVideoElement>('.viewer video');
        return !!video?.videoWidth && video.videoWidth / video.videoHeight;
      }),
    );
    await page.drawn();
    const large = await shape('.viewer .frame');
    assert.ok(Math.abs(large - file) < 0.05, `${large} and ${file}`);
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
    assert.equal(await shape(small), before);
    await staysAt(page, place);
  },
);

scenario(
  'a second click on play neither pauses the video that it opened nor closes it',
  async (world) => {
    const page = await world.open();
    await page.resize(1200, 900);
    await openChat(page, chat);
    await page.find('button', 'Tocar o vídeo');
    // The same one as above.
    const start = (await page.all('button', 'Tocar o vídeo')).at(-2)!;
    const time = () =>
      page.run(() => {
        const video = document.querySelector<HTMLVideoElement>('.viewer video');
        return video && !video.paused ? video.currentTime : 0;
      });
    // Below where the video opens, a click closes it.
    const [x, y] = await page.run((start) => {
      const middle = () => {
        const { left, top, width, height } = start.getBoundingClientRect();
        return [left + width / 2, top + height / 2] as const;
      };
      document.querySelector('.area')!.scrollTop += middle()[1] - 745;
      return middle();
    }, start);
    await page.drawn();
    await page.clickAt(Math.round(x), Math.round(y), 2);
    await until('the video to play', async () => (await time()) > 1);
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
    // One that comes once it plays. By hand: the two of the driver are faster than that, and one
    // after a wait can be too late to be the second of two.
    await page.clickOn(start);
    await until('the video to play again', async () => (await time()) > 0);
    await page.run(() =>
      document
        .querySelector('.viewer video')!
        .dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true })),
    );
    await until('the video to go on', async () => (await time()) > 2);

    // Each click of its own still pauses it, or plays it.
    await page.clickAt(600, 400);
    await until('the pause', async () => (await time()) === 0);
    await page.clickAt(600, 400);
    await until('the video again', async () => (await time()) > 0);
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
  },
);

scenario(
  'a video that the player refuses is tried again without another download, and then offers a way out',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, chat);
    await page.find('button', 'Tocar o vídeo');
    const videos = await page.all('button', 'Tocar o vídeo');
    /** The player takes a file that does not exist this many times, instead of the real one. */
    const refuse = (times: number) =>
      page.run((times) => {
        const { set } = Object.getOwnPropertyDescriptor(
          HTMLMediaElement.prototype,
          'src',
        )!;
        Object.defineProperty(HTMLVideoElement.prototype, 'src', {
          configurable: true,
          set(this: HTMLVideoElement, url: string) {
            set!.call(this, times-- > 0 ? 'blob:nothing' : url);
          },
        });
      }, times);
    // The last one is broken, and this one plays also without a decoder of H.264.
    const start = videos.at(-2)!;
    await refuse(3);
    await page.clickOn(start);
    const viewer = await page.find('dialog', 'Vídeo');
    await page.see('O vídeo não abriu', viewer);
    await page.find('button', 'Baixar o vídeo', viewer);
    await refuse(2);
    await page.click('button', 'Tentar de novo', viewer);
    await until('it playing', () =>
      page.run(() => (document.querySelector('video')?.currentTime ?? 0) > 0.1),
    );

    const brought = account.commands
      .filter(({ command }) => command === 'download')
      .map(({ messageId }) => messageId);
    assert.deepEqual(brought, [...new Set(brought)]);
  },
);
