import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  goTo,
  keyOf,
  messageWith,
  openChat,
  placeOf,
  staysAt,
} from './support/conversation.ts';
import type { Account, Command } from './support/account.ts';
import type { Element, Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const chat = 'Mostruário de Mensagens';

/** Whether a command asks for the file of the message in this row. */
async function isFor(
  page: Page,
  row: Element,
): Promise<(command: Command) => boolean> {
  const key = await keyOf(page, row);
  return ({ command, messageId }) =>
    command === 'download' && key.endsWith(` ${String(messageId)}`);
}

/** How many of these commands ask for that file. */
const downloads = async (
  page: Page,
  row: Element,
  commands: readonly Command[],
): Promise<number> => commands.filter(await isFor(page, row)).length;

/** How far the video in this message is, in seconds, while it plays. */
const played = (page: Page, row: Element) =>
  page.run((row) => {
    const video = row.querySelector('video');
    return video && !video.paused ? video.currentTime : 0;
  }, row);

scenario(
  'a video waits for a click, can be cancelled, and plays in its place',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, chat);
    // The WebM one, which plays without a decoder of H.264.
    const row = await messageWith(page, '0:12 · 200 kB');
    await page.find('button', /^Tocar o vídeo/, row);
    assert.equal(await downloads(page, row, account.commands), 0);

    // Only its own: the app brings few at once, and the messages around it have files too.
    const answer = account.holdAnswersTo(await isFor(page, row));
    await page.click('button', /^Tocar o vídeo/, row);
    await page.see('Carregando…', row);
    const coming = () => downloads(page, row, account.pending);
    await until('the request', async () => (await coming()) === 1);
    await page.click('button', 'Cancelar', row);
    await page.find('button', /^Tocar o vídeo/, row);
    // Its answer is held, so only the app can end it.
    await until('the app to let go of it', async () => (await coming()) === 0);
    // The click brought it whole on screen: from here on nothing moves.
    const place = await placeOf(page, row);
    answer();
    await page.click('button', /^Tocar o vídeo/, row);
    await until('the video to play', async () => (await played(page, row)) > 1);
    assert.equal(await downloads(page, row, account.commands), 2);
    await staysAt(page, place);
  },
);

/** A song, which comes only with a click: a voice message comes before. */
const songIn = (page: Page) =>
  page.run(() =>
    [...document.querySelectorAll('[data-key]')].find((row) =>
      row.querySelector('.audio[aria-label="Áudio"]'),
    )!,
  );

/** How far the audio in this message is, in seconds. */
const heard = async (page: Page, row: Element) =>
  page.run(
    (slider) => (slider as HTMLInputElement).valueAsNumber,
    await page.find('slider', 'Posição no áudio', row),
  );

/** Clicks, and gives what lets the file come. */
async function ask(
  page: Page,
  account: Account,
  name: string | RegExp,
  row: Element,
): Promise<() => void> {
  const answer = account.holdAnswersTo(await isFor(page, row));
  await page.click('button', name, row);
  await until('what says that it is coming', () =>
    page.run(
      (row) => row.querySelector('[aria-label="Carregando"]') !== null,
      row,
    ),
  );
  await until('the request', async () => {
    return (await downloads(page, row, account.pending)) === 1;
  });
  return answer;
}

scenario(
  'a video plays by itself although it comes after the click, and only one thing plays at a time',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, chat);
    // WebKit lets a player with sound start alone for sure only when it was there at the click.
    // One that is made later starts most times, and other times waits for a second click.
    await page.run(() =>
      addEventListener('click', () =>
        Object.assign(window, { atClick: document.querySelector('video') }),
      ),
    );
    const video = await messageWith(page, '0:12 · 200 kB');
    const answer = await ask(page, account, /^Tocar o vídeo/, video);
    const isTheSame = () =>
      page.run(() => {
        const { atClick } = window as unknown as { atClick: object | null };
        return atClick !== null && atClick === document.querySelector('video');
      });
    assert.ok(await isTheSame(), 'no player at the click');
    answer();
    await until(
      'the video to play',
      async () => (await played(page, video)) > 0,
    );
    assert.ok(await isTheSame(), 'another player plays');

    const song = await songIn(page);
    (await ask(page, account, 'Tocar', song))();
    await until('the audio to play', async () => (await heard(page, song)) > 0);
    assert.equal(await played(page, video), 0);

    const player = await page.run((row) => row.querySelector('video')!, video);
    await page.clickOn(player);
    await until('the video again', async () => (await played(page, video)) > 0);
    await page.find('button', 'Tocar', song);
    assert.deepEqual(await page.all('button', 'Pausar', song), []);
  },
);

scenario(
  'a video that went out of sight goes on from where it was',
  async (world) => {
    const page = await world.open();
    await openChat(page, chat);
    // At first the app hears of nothing: neither that it is there nor how far it is.
    await page.run(() => {
      document.body.dataset.deaf = '';
      for (const name of ['loadedmetadata', 'timeupdate'])
        addEventListener(
          name,
          (event) => {
            if (event.isTrusted && document.body.dataset.deaf !== undefined)
              event.stopImmediatePropagation();
          },
          true,
        );
    });
    const video = await messageWith(page, '0:12 · 200 kB');
    await page.click('button', /^Tocar o vídeo/, video);
    await until(
      'the video to play',
      async () => (await played(page, video)) > 1,
    );
    // WebKit can tell late that it is there, and then it does not go back.
    const [before, after] = await page.run((row) => {
      const video = row.querySelector('video')!;
      const before = video.currentTime;
      video.dispatchEvent(new Event('loadedmetadata'));
      delete document.body.dataset.deaf;
      return [before, video.currentTime] as const;
    }, video);
    assert.ok(after >= before, `from ${before} to ${after}`);
    await until(
      'the video to go on',
      async () => (await played(page, video)) > 2,
    );
    const region = await page.find('region', 'Mensagens');
    await until('the video to be let go', async () => {
      await page.wheel(region, -400);
      await page.drawn();
      return page.run(() => document.querySelector('video') === null);
    });
    // It never plays from its start, not even until the app hears that WebKit has it.
    await page.run(() => {
      const heard: number[] = [];
      Object.assign(window, { heard });
      addEventListener(
        'loadedmetadata',
        (event) => event.stopImmediatePropagation(),
        true,
      );
      for (const name of ['playing', 'timeupdate'])
        addEventListener(
          name,
          ({ target }) => {
            const { paused, readyState, currentTime } =
              target as HTMLVideoElement;
            if (!paused && readyState > 1) heard.push(currentTime);
          },
          true,
        );
    });
    await page.click('button', /^Tocar o vídeo/, video);
    const heard = await until('the video again', async () => {
      const times = await page.run(
        () => (window as unknown as { heard: number[] }).heard,
      );
      return times.length > 2 && times;
    });
    assert.ok(Math.min(...heard) > 1.5, `played at ${heard.join(', ')}`);
  },
);

scenario(
  'of the files that come after the person left the chat, only an audio plays',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // Also a player that is no longer in the page could be heard.
    await page.run(() => {
      const all = new Set<HTMLMediaElement>();
      Object.assign(window, { all });
      const { load, play } = HTMLMediaElement.prototype;
      HTMLMediaElement.prototype.load = function (this: HTMLMediaElement) {
        all.add(this);
        load.call(this);
      };
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        all.add(this);
        return play.call(this);
      };
    });
    const leave = async (name: string | RegExp, row: Element) => {
      const answer = await ask(page, account, name, row);
      await openChat(page, 'Clube do Balão');
      answer();
      await until('the answers', () => account.pending.length === 0);
      await page.drawn();
    };
    const playing = () =>
      page.run(
        () =>
          [...(window as unknown as { all: Set<HTMLMediaElement> }).all].filter(
            (player) => !player.paused || player.hasAttribute('src'),
          ).length,
      );
    await openChat(page, chat);
    await leave(/^Tocar o vídeo/, await messageWith(page, '0:12 · 200 kB'));
    assert.equal(await playing(), 0);
    await openChat(page, chat);
    await leave('Tocar', await songIn(page));
    const line = await page.find('group', 'Tocando');
    assert.equal(await playing(), 1);
    await page.click('button', 'Fechar', line);
    await page.gone('group', 'Tocando');
    assert.equal(await playing(), 0);
  },
);

scenario(
  'a PDF opens over the window, and says why when it cannot',
  async (world) => {
    const page = await world.open();
    // Room for the document above the message that leads to it.
    await page.resize(960, 850);
    const [account] = world.accounts;
    const old = await goTo(page, chat, 'Só o celular ainda tem este');
    const paper = await messageWith(page, 'relatorio-ficticio');
    assert.equal(await downloads(page, paper, account.commands), 0);
    await page.click('button', /^Abrir relatorio/, paper);
    await page.find('dialog', /^relatorio-ficticio/);
    // The viewer of the system is a page in a page.
    await until('the words of the PDF', () =>
      page.inFrame(2, () => page.sees('Nada aqui é de uma pessoa.')),
    );
    await page.click('button', 'Fechar');
    await page.gone('dialog', /./);

    await page.click('button', /^Abrir antigo/, old);
    const viewer = await page.find('dialog', 'antigo.pdf');
    await page.see('Não está mais no servidor.', viewer);
    await page.find('button', 'Pedir ao celular', viewer);
    await page.click('button', 'Fechar');
    await page.gone('dialog', /./);

    // Its name says PDF, and its bytes say HTML.
    const pretender = await messageWith(page, 'parece-um');
    // Neither is its first page an image, so one is drawn, with its type.
    await page.see('PDF', pretender);
    await page.click('button', /^Abrir parece-um\.pdf/, pretender);
    const refused = await page.find('dialog', 'parece-um.pdf');
    await page.see('Este formato não abre aqui.', refused);
    assert.deepEqual(await page.all('button', 'Tentar de novo', refused), []);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'a document goes whole to the downloads without a question and replaces nothing, or where the person chooses',
  async (world) => {
    const page = await world.open();
    // Room for the document below the message that leads to it, and in the list over the toasts.
    await page.resize(960, 980);
    const [account] = world.accounts;
    // It has no words to search for, so the way to it is a message nearby.
    await goTo(page, chat, 'Só o celular ainda tem este');
    const sheet = await messageWith(page, 'caixasvsc');
    // Until they are whole they have a hidden name, or nothing in them.
    const areSaved = (count: number) =>
      until(`${count} saved files`, () => {
        const { saved } = world;
        return (
          saved.length === count &&
          saved.every(({ name, text }) => !name.startsWith('.') && text)
        );
      });
    // A click on the card opens it, so only the arrow downloads.
    await page.find('button', /^Abrir .*caixasvsc\.csv, 1 kB$/, sheet);
    await page.click('button', /^Baixar .*caixasvsc\.csv$/, sheet);
    await areSaved(1);
    // The page hears of it a little later.
    await until('the tick', () =>
      page.run(
        (row) => row.querySelector('[aria-label="Baixado"]') !== null,
        sheet,
      ),
    );
    await page.click('button', /^Baixar .*caixasvsc\.csv$/, sheet);
    await areSaved(2);
    // The arrow was a ring meanwhile, and it still has the keyboard.
    assert.match(
      await page.run(
        () => document.activeElement?.getAttribute('aria-label') ?? '',
      ),
      /^Baixar .*caixasvsc\.csv$/,
    );
    // Its declared name tries to leave the folder and to hide how it ends.
    const saved = ['_caixasvsc (2).csv', '_caixasvsc.csv'].map((name) => ({
      name,
      mode: 0o600,
      text: 'fruta;caixas\nlimao;12\nabacaxi;7\n',
    }));
    const inOrder = () =>
      world.saved.toSorted((one, other) => (one.name < other.name ? -1 : 1));
    assert.deepEqual(inOrder(), saved);
    assert.deepEqual(world.opened, []);
    await page.click('button', 'Mostrar na pasta');
    await until('the folder to show', () => world.opened.length > 0);
    assert.match(world.opened.join(), /^[^,]+\/Downloads$/);

    // From its menu too. Option is for the place of this one only.
    await page.rightClick(
      await page.find('button', /^Abrir .*csv, 1 kB$/, sheet),
    );
    await page.find('menuitem', 'Baixar');
    const release = await page.hold('Alt');
    await page.find('menuitem', 'Salvar como…');
    await release();
    await page.click('menuitem', 'Baixar');
    await areSaved(3);
    saved.push({ ...saved[0]!, name: '_caixasvsc (3).csv' });
    saved.sort((one, other) => (one.name < other.name ? -1 : 1));

    // Giving up the place asks the runtime for nothing.
    await page.click('button', 'Configurações');
    await page.click('button', 'Conversas');
    await page.see('Downloads');
    await page.click('switch', 'Perguntar onde salvar');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    const again = await messageWith(page, 'caixasvsc');
    await page.click('button', /^Baixar .*caixasvsc\.csv$/, again);
    await world.answerSave('Escape');
    assert.equal(await downloads(page, again, account.commands), 3);

    // This one stops half way until the test lets it go on, so only the app can end it.
    const long = () => messageWith(page, 'caixas-de-muitos-anos');
    const rest = account.holdAnswersTo(
      await isFor(page, await long()),
      2_000_000,
    );
    await page.click('button', /^Baixar .*csv$/, await long());
    await world.answerSave('Enter');
    await page.find('progressbar', 'Baixando', await long());
    // It goes on in another chat, and stops when asked to.
    await openChat(page, 'Clube do Balão');
    await openChat(page, chat);
    await page.find('progressbar', 'Baixando', await long());
    const coming = async () => downloads(page, await long(), account.pending);
    assert.equal(await coming(), 1);
    await page.click('button', /^Cancelar caixas/, await long());
    await page.find('button', /^Baixar .*csv$/, await long());
    await until('the app to let go of it', async () => (await coming()) === 0);
    rest();
    assert.deepEqual(inOrder(), saved);

    // The whole card downloads what the app does not open.
    const letter = await messageWith(page, 'Convite do clube');
    await page.click('button', /^Baixar Convite do clube\.docx, 1 kB$/, letter);
    await world.answerSave('Enter');
    await areSaved(4);
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'an open photo comes over its preview, in the same place, and a photo and a video are saved whole',
  async (world) => {
    writeFileSync(world.preferences, '{ "askWhere": true }', { mode: 0o600 });
    const page = await world.open();
    await page.resize(1500, 900);
    const [account] = world.accounts;
    await openChat(page, chat);
    await page.click('button', chat);
    const answer = account.holdAnswersTo('download');
    await page.click('button', 'Mídia');
    const panel = await page.find('region', 'Mídia, links e docs');
    await page.find('button', /^Foto de/, panel);
    // The one without words, after four that do not come as the others.
    const photo = (await page.all('button', /^Foto de/, panel))[4]!;
    await page.clickOn(photo);
    const viewer = await page.find('dialog', 'Foto');
    const placeOfIts = (part: string) =>
      page.run((part) => {
        const element = document.querySelector(`.viewer figure ${part}`);
        if (!element || element.getAnimations().length) return null;
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left, top, width, height].map(Math.round);
      }, part);
    const place = await until('the preview', () => placeOfIts('.frame'));
    answer();
    await until('the photo alone', async () =>
      page.run(() => !document.querySelector('.viewer .room')),
    );
    assert.deepEqual(await placeOfIts('> img'), place);

    const save = async (
      viewer: Element,
      what: string,
      name: RegExp,
      file: string,
    ) => {
      await page.click('button', `Baixar ${what}`, viewer);
      await world.answerSave('Enter');
      const [saved] = await until(`${what} to be saved`, () => {
        const found = world.saved.filter((one) => name.test(one.name));
        return found.length > 0 && found;
      });
      const media = new URL(
        '../crates/fictional-server/media/',
        import.meta.url,
      );
      assert.equal(saved!.text, readFileSync(new URL(file, media), 'utf8'));
      assert.equal(saved!.mode, 0o600);
    };
    // Until it is whole it has a hidden name.
    await save(viewer, 'a foto', /^Foto [\d-]+ [\d.]+\.jpg$/, 'wide.jpg');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    const video = (await page.all('button', /^Vídeo de/, panel)).at(-1)!;
    await page.clickOn(video);
    const player = await page.find('dialog', 'Vídeo');
    await save(player, 'o vídeo', /^Vídeo [\d-]+ [\d.]+\.mp4$/, 'clip.mp4');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the files among the chosen messages come one after the other, and are said once',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 850);
    const [account] = world.accounts;
    await goTo(page, chat, 'Só o celular ainda tem este');
    const long = await messageWith(page, 'caixas-de-muitos-anos');
    const rest = account.holdAnswersTo(await isFor(page, long), 2_000_000);
    await page.rightClick(
      await page.find(
        'button',
        /^Abrir .*csv, 1 kB$/,
        await messageWith(page, 'caixasvsc'),
      ),
    );
    await page.click('menuitem', 'Selecionar');
    await page.find('button', 'Baixar 1 arquivo');
    await page.click(
      'checkbox',
      /^Selecionar/,
      await messageWith(page, 'caixas-de-muitos-anos'),
    );
    await page.click('button', 'Baixar 2 arquivos');
    // The choice ends, and what is late says so.
    await page.gone('button', 'Cancelar a seleção');
    await page.see('Baixando 2 de 2…');
    assert.deepEqual(
      world.saved.map(({ name }) => name),
      ['_caixasvsc.csv'],
    );
    rest();
    // The server takes some ten seconds with this one.
    await until('both files', () => page.sees('2 arquivos baixados'), 30_000);
    await page.find('button', 'Mostrar na pasta');
    assert.deepEqual(world.saved.map(({ name }) => name).toSorted(), [
      '_caixasvsc.csv',
      'caixas-de-muitos-anos.csv',
    ]);

    // Those that came together need no choosing.
    await page.rightClick(
      await page.find(
        'button',
        /^Abrir .*csv, 1 kB$/,
        await messageWith(page, 'caixasvsc'),
      ),
    );
    await page.find('menuitem', 'Baixar as 5');
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'without its folder a file is not brought, and the app offers another',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 850);
    const [account] = world.accounts;
    await goTo(page, chat, 'Só o celular ainda tem este');
    const sheet = await messageWith(page, 'caixasvsc');
    world.dropDownloads();
    await page.click('button', /^Baixar .*caixasvsc\.csv$/, sheet);
    await page.see('Sem acesso à pasta.');
    await page.find('button', 'Mudar pasta');
    assert.equal(await downloads(page, sheet, account.commands), 0);
  },
);

scenario(
  'an open video has controls of the app and the keys, also one sent as a document, and says when it does not play',
  async (world) => {
    const page = await world.open();
    await page.resize(1200, 900);
    const row = await goTo(page, chat, 'O passeio de balão, inteiro');
    await page.click('button', /^Abrir Passeio de balão\.webm/, row);
    const viewer = await page.find('dialog', 'Vídeo');
    await page.see('Passeio de balão.webm', viewer);
    const video = () =>
      page.run(() => {
        const video = document.querySelector<HTMLVideoElement>('.viewer video');
        return (
          video && {
            time: video.currentTime,
            paused: video.paused,
            muted: video.muted,
            controls: video.controls,
          }
        );
      });
    const plays = () =>
      until('the video to play', async () => {
        const now = await video();
        return now !== null && !now.paused && now.time > 0.3;
      });
    const isSeen = () =>
      page.run(
        () => getComputedStyle(document.querySelector('.viewer .bar')!).opacity,
      );
    await plays();
    assert.equal((await video())!.controls, false);

    // What is around it goes only while it plays.
    await page.point({ x: 600, y: 300 });
    await until('the bar to go', async () => (await isSeen()) === '0');
    await page.type(' ');
    await until('the bar again', async () => (await isSeen()) === '1');
    const { time, paused } = (await video())!;
    assert.ok(paused);
    // From the line, an arrow goes through the video. From anywhere else, to the one beside it.
    const line = await page.find('slider', 'Posição no vídeo', viewer);
    await page.run((line) => line.focus(), line);
    await page.press('ArrowRight');
    await until('5 seconds more', async () => {
      return Math.abs((await video())!.time - time - 5) < 0.1;
    });
    // Dragged, and let go over the video, it goes there and closes nothing.
    const [left, middle, width] = await page.run((line) => {
      const { left, top, width, height } = line.getBoundingClientRect();
      return [left, top + height / 2, width] as const;
    }, line);
    await page.point({ x: left + width * 0.8, y: middle }, 'down');
    await page.point({ x: left + width * 0.3, y: middle - 200 });
    await page.point({ x: left + width * 0.3, y: middle - 200 }, 'up');
    await until('the place it was let go at', async () => {
      const now = await video();
      return now !== null && now.time > 3 && now.time < 5;
    });
    await page.find('dialog', 'Vídeo');
    await page.click('button', 'Tirar o som', viewer);
    assert.equal((await video())!.muted, true);
    // The mouse left the keyboard on that button, and the space bar is still of the video.
    await page.type(' ');
    await plays();
    assert.equal((await video())!.muted, true);
    await page.click('button', 'Ligar o som', viewer);
    await until('some way to go back', async () => (await video())!.time > 4);

    // Esc leaves the full screen first.
    const isFull = () => page.run(() => document.fullscreenElement !== null);
    await page.click('button', 'Tela cheia', viewer);
    await until('the full screen', isFull);
    await page.find('button', 'Sair da tela cheia');
    // The arrows stay in the video there, also after a click on the bar.
    await page.click('button', 'Tirar o som');
    const before = (await video())!.time;
    await page.press('ArrowLeft');
    await until('5 seconds less', async () => {
      return (await video())!.time < before - 2;
    });
    await page.press('Escape');
    await until('the window again', async () => !(await isFull()));
    await page.find('dialog', 'Vídeo');

    // Of the others, the arrows start none, and a click starts one.
    await page.click('button', 'Anterior', viewer);
    await page.see('balao-murcho.mov', viewer);
    await page.find('button', 'Tocar o vídeo', viewer);
    await page.press('ArrowRight');
    await page.see('Passeio de balão.webm', viewer);
    assert.equal(await video(), null);
    await page.press('ArrowLeft');
    await page.see('balao-murcho.mov', viewer);
    const others = await page.find('group', 'Fotos e vídeos', viewer);
    await page.clickOn(
      await page.run(
        (others) => others.children[others.children.length - 2]!,
        others,
      ),
    );
    await page.see('Passeio de balão.webm', viewer);
    await plays();

    await page.click('button', 'Anterior', viewer);
    await page.type(' ');
    const says = () => page.sees('O vídeo não abriu.', viewer);
    await until('that it does not play', says, 30_000);
    await page.find('button', 'Baixar balao-murcho.mov', viewer);
    // A busy WebKit at times tells no error, and only that nothing more comes.
    await page.run(() =>
      addEventListener(
        'error',
        (event) => event.stopImmediatePropagation(),
        true,
      ),
    );
    await page.click('button', 'Tentar de novo', viewer);
    await until('the same without an error', async () => {
      await page.run(() =>
        document.querySelector('video')?.dispatchEvent(new Event('stalled')),
      );
      return says();
    });
    await page.press('Escape');
    await page.gone('dialog', 'Vídeo');
    // The card of that MOV opens it as well.
    await page.click('button', /^Abrir balao-murcho\.mov/);
    await page.see('balao-murcho.mov', await page.find('dialog', 'Vídeo'));
  },
);
