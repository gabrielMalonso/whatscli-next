import assert from 'node:assert/strict';
import {
  findChat,
  chooseAccount,
  lastRow,
  openChat,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

/** This screen has no microphone. In its place, a tone that goes up and down. */
const giveMicrophone = (page: Page): Promise<void> =>
  page.run(() => {
    const given: MediaStreamTrack[] = [];
    Object.assign(window, { given });
    // WebKit can drop what is set on `navigator.mediaDevices` itself, and make it again.
    MediaDevices.prototype.getUserMedia = () => {
      const context = new AudioContext();
      const end = context.createMediaStreamDestination();
      const loud = new GainNode(context, { gain: 0.3 });
      const waves = new OscillatorNode(context, { frequency: 2 });
      waves.connect(loud.gain);
      waves.start();
      const tone = new OscillatorNode(context, { frequency: 330 });
      tone.connect(loud).connect(end);
      tone.start();
      given.push(...end.stream.getTracks());
      return Promise.resolve(end.stream);
    };
  });
/** Of each time that it was asked for: whether it still listens. */
const microphones = (page: Page): Promise<boolean[]> =>
  page.run(() =>
    (window as unknown as { given: MediaStreamTrack[] }).given.map(
      ({ readyState }) => readyState === 'live',
    ),
  );
/** What the bar says, in seconds. */
const time = (page: Page): Promise<number> =>
  page.run(() => {
    const [minutes, seconds] = document
      .querySelector('.recording time')!
      .textContent.split(':')
      .map(Number);
    return minutes! * 60 + seconds!;
  });
/** What the bar says that it does. */
const says = (page: Page, what: string) =>
  until(what, () =>
    page.run(
      (name) =>
        document.querySelector(`.recording [aria-label="${name}"]`) !== null,
      what,
    ),
  );
const reaches = (page: Page, seconds: number) =>
  until(`${seconds} s of sound`, async () => (await time(page)) >= seconds);

scenario(
  'a voice message is recorded, waits in its own chat, is heard, and goes once',
  async (world) => {
    const page = await world.open();
    const [account, other] = world.accounts;
    const sent = () => account.actions;
    await giveMicrophone(page);
    await openChat(page, 'Capitão Cenoura');
    // With something written, the button sends it.
    await page.type('Oi');
    await page.find('button', 'Enviar');
    await page.gone('button', 'Gravar áudio');
    await page.press('Control', 'a');
    await page.press('Delete');

    const height = () =>
      page.run(() => document.querySelector('.composer')!.clientHeight);
    const written = await height();
    await page.click('button', 'Gravar áudio');
    await reaches(page, 1);
    await page.gone('textbox', 'Mensagem');
    // It takes the room of one line of text, also paused, and the messages stay.
    assert.equal(await height(), written);
    assert.deepEqual(await microphones(page), [true]);

    // The search window does not come over it.
    const search = 'Buscar conversas, mensagens e ações';
    await page.press('Control', 'k');
    await reaches(page, 2);
    assert.deepEqual(await page.all('dialog', search), []);
    assert.ok(
      await page.run(() =>
        document
          .querySelector('.list [aria-label=Buscar]')!
          .matches(':disabled'),
      ),
    );
    assert.deepEqual(await microphones(page), [true]);

    // Nothing is recorded under the settings.
    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    assert.deepEqual(await microphones(page), [false]);
    // So the level there never listens beside it, and what was recorded stays.
    await page.click('button', 'Áudio');
    await until('the level', () =>
      page.run(
        () => document.querySelector('[role=meter]')!.ariaValueNow !== '0',
      ),
    );
    assert.deepEqual(await microphones(page), [false, true]);
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    assert.deepEqual(await microphones(page), [false, false]);
    assert.ok((await time(page)) >= 2);
    assert.equal(await height(), written);
    // Paused, it waits under the search window.
    await page.press('Control', 'k');
    await page.find('dialog', search);
    await page.press('Escape');
    await page.gone('dialog', search);
    await page.click('button', 'Continuar gravando');
    await reaches(page, 3);

    // Nothing is recorded, or sent, out of its chat and its account.
    await openChat(page, 'Clube do Balão');
    assert.deepEqual(await microphones(page), Array(3).fill(false));
    await page.find('button', 'Gravar áudio');
    await findChat(page, /^Capitão Cenoura.*Rascunho:.*Áudio/);
    await chooseAccount(page, other.name);
    await page.find('option', /./);
    await chooseAccount(page, account.name);
    await openChat(page, 'Capitão Cenoura');
    const before = await time(page);
    assert.ok(before >= 3);

    await page.click('button', 'Continuar gravando');
    await reaches(page, before + 1);
    await page.click('button', 'Pausar');
    assert.deepEqual(await microphones(page), Array(4).fill(false));
    await page.find('button', 'Ouvir');
    const length = await time(page);
    await page.click('button', 'Ouvir');
    await page.find('button', 'Parar de ouvir');
    // To its end, and it can be heard again.
    await page.find('button', 'Ouvir');
    assert.deepEqual(sent(), []);

    // The first request to close is held, so it is not lost unseen.
    await world.pressClose();
    await page.see('Há um áudio que não foi enviado.');

    await page.click('button', 'Enviar');
    await until('the voice message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.tick === 'Entregue';
    });
    await page.find('textbox', 'Mensagem');
    const [voice, ...more] = sent();
    assert.deepEqual(more, []);
    assert.deepEqual(
      [voice!.kind, voice!.mime, voice!.voice, voice!.caption],
      ['audio', 'audio/ogg; codecs=opus', true, undefined],
    );
    assert.ok(
      Math.abs(Number(voice!.seconds) - length) <= 1,
      `${voice!.seconds} s, and the bar said ${length}`,
    );
    const waveform = Buffer.from(String(voice!.waveform), 'base64');
    assert.equal(waveform.length, 64);
    assert.ok(Math.max(...waveform) > 30, 'it was not silence');
    assert.deepEqual(other.actions, []);

    // It can be thrown away, and the box is back with the keyboard.
    await page.click('button', 'Gravar áudio');
    await reaches(page, 1);
    await page.click('button', 'Descartar');
    await page.find('textbox', 'Mensagem');
    await page.type('Oi');
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'Oi',
    );
    assert.deepEqual(await microphones(page), Array(5).fill(false));
    assert.equal(sent().length, 1);
  },
  { actions: ['send-media'] },
);

scenario(
  'the noise is taken out of the next voice message once the settings say so',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // A microphone in an empty and noisy room, which the system gives a second before it listens.
    await page.run(() => {
      const given: MediaStreamTrack[] = [];
      const echo: unknown[] = [];
      Object.assign(window, { given, echo });
      MediaDevices.prototype.getUserMedia = (asked) => {
        echo.push((asked!.audio as MediaTrackConstraints).echoCancellation);
        const context = new AudioContext();
        const end = context.createMediaStreamDestination();
        given.push(...end.stream.getTracks());
        const second = context.createBuffer(1, context.sampleRate, 48_000);
        const sound = second.getChannelData(0);
        for (let at = 0; at < sound.length; at++)
          sound[at] = (Math.random() - 0.5) / 5;
        const noise = new AudioBufferSourceNode(context, {
          buffer: second,
          loop: true,
        });
        noise.connect(end);
        // The first one gives nothing at all.
        if (given.length > 1) noise.start(context.currentTime + 1);
        return Promise.resolve(end.stream);
      };
    });
    await openChat(page, 'Capitão Cenoura');
    // Given up before there is sound, it is free at once.
    await page.click('button', 'Gravar áudio');
    await says(page, 'Abrindo o microfone');
    await page.click('button', 'Descartar');
    assert.deepEqual(await microphones(page), [false]);
    /** How loud a voice message is where it begins and in its second half, from 0 to 100. */
    const loudness = async (): Promise<[number, number]> => {
      const before = account.actions.length;
      await page.click('button', 'Gravar áudio');
      await says(page, 'Abrindo o microfone');
      await says(page, 'Gravando');
      await reaches(page, 3);
      await page.click('button', 'Enviar');
      await until(
        'the voice message to leave',
        () => account.actions.length > before,
      );
      await page.find('textbox', 'Mensagem');
      const { waveform } = account.actions.at(-1)!;
      const bars = Buffer.from(String(waveform), 'base64');
      return [bars[0]!, Math.max(...bars.subarray(32))];
    };
    const turnOn = async (name: string) => {
      await page.press('Control', ',');
      await page.click('button', 'Áudio');
      await page.click('switch', name);
      await page.press('Escape');
      await page.gone('dialog', 'Configurações');
    };
    // Only who has speakers asks the system to take out what they play, and loses nothing either.
    await turnOn('Tirar o som das caixas ao gravar');
    const [start, asItIs] = await loudness();
    assert.ok(start > 40 && asItIs > 40, `${start} and ${asItIs}`);
    const echo = await page.run(
      () => (window as unknown as { echo: unknown[] }).echo,
    );
    assert.deepEqual([echo[0], echo.at(-1)], [false, true]);
    await turnOn('Reduzir o ruído ao gravar');
    const [, without] = await loudness();
    assert.ok(without < asItIs / 4, `${without} of ${asItIs}`);

    // A filter that never loads takes nothing from a short one, at its start or at its end.
    await page.run(() => {
      const { addModule } = AudioWorklet.prototype;
      AudioWorklet.prototype.addModule = function (url) {
        return String(url).includes('tap')
          ? addModule.call(this, url)
          : new Promise(() => {});
      };
    });
    const now = () => page.run(() => performance.now());
    await page.click('button', 'Gravar áudio');
    await says(page, 'Gravando');
    const from = await now();
    await until('a short sentence', async () => (await now()) > from + 500);
    const spoken = (await now()) - from;
    await page.click('button', 'Pausar');
    await page.click('button', 'Ouvir');
    const length = await until('its length', () =>
      page.run(
        () =>
          document.querySelector<HTMLAudioElement>('.recording audio')!
            .duration || null,
      ),
    );
    assert.ok(length * 1000 >= spoken, `${length} s of ${spoken} ms`);
    await page.click('button', 'Enviar');
    await until('it to leave', () => account.actions.length > 2);
    const { waveform } = account.actions.at(-1)!;
    const bars = Buffer.from(String(waveform), 'base64');
    assert.ok(Math.min(...bars) > 40, `${[...bars]}`);
  },
  { actions: ['send-media', 'send-media', 'send-media'] },
);

scenario(
  'without a microphone, or with an older runtime, it says so and loses nothing',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await openChat(page, 'Capitão Cenoura');
    // The real one: this screen has none.
    await page.click('button', 'Gravar áudio');
    await page.see('Nenhum microfone encontrado.');
    await page.find('textbox', 'Mensagem');

    await giveMicrophone(page);
    await account.order('older');
    await page.click('button', 'Gravar áudio');
    await reaches(page, 1);
    await page.click('button', 'Enviar');
    await page.see(
      'Não enviada: atualize o runtime desta conta para enviar mensagens de voz.',
    );
    assert.equal(account.actions.length, 1);
    // It is nowhere else: another chat, and closing the app, say that it is here.
    await openChat(page, 'Clube do Balão');
    await findChat(page, /^Capitão Cenoura.*Não enviada:.*Áudio/);
    await page.hover(await page.find('button', 'Mais opções'));
    await until('its words', () => world.showsWords());
    await world.pressClose();
    await page.see('Há um áudio que não foi enviado.');
    // They are in a window of their own, which nobody closes: without it the app may end.
    assert.ok(await world.showsWords());
    await openChat(page, 'Capitão Cenoura');
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await until('the voice message to be delivered', async () => {
      const row = await lastRow(page);
      return row?.tick === 'Entregue';
    });
    assert.equal(account.actions.length, 2);
  },
  { actions: ['send-media'] },
);
