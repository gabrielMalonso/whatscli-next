import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  findChat,
  chooseAccount,
  delivered,
  goTo,
  openChat,
  watchNewest,
  wordsOf,
} from './support/conversation.ts';
import { giveMicrophone } from './support/microphone.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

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
    await page.see('Áudio por enviar. Feche de novo');

    const seen = await watchNewest(page);
    await page.click('button', 'Enviar');
    await delivered(page);
    // What says how it goes never made it taller, nor does the message that takes its place.
    assert.equal((await seen()).heights.length, 1);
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
  'Esc throws a voice message away as its bin does, after what is open over the chat',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    await account.receive('Capitão', 'Que horas você chega?');
    await giveMicrophone(page);
    /** A voice message of the chat has the same name as the bar. */
    const bar = () =>
      page.run(() => document.querySelector('.recording') !== null);
    /** The box is back, with the keyboard, and the microphone is free. */
    const thrownAway = async () => {
      await page.find('textbox', 'Mensagem');
      await until('the choice', async () => !(await bar()));
      assert.ok(
        await page.run(() => document.activeElement!.matches('.box *')),
      );
      assert.ok(!(await microphones(page)).includes(true));
    };
    const stays = () => until('the recording', bar);
    /** What a key that is not let go sends. */
    const held = () =>
      page.run(() => {
        const options = { key: 'Escape', repeat: true, bubbles: true };
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', options),
        );
      });
    const record = async () => {
      await page.click('button', 'Gravar áudio');
      await reaches(page, 1);
    };

    // One that waits in another chat is not touched.
    await openChat(page, 'Clube do Balão');
    await record();
    await openChat(page, 'Capitão Cenoura');
    await page.press('Escape');

    // While it records. The quote stays, as with the bin, also while the key is held.
    await page.rightClick(await wordsOf(page, 'Que horas você chega?'));
    await page.click('menuitem', 'Responder');
    await record();
    await page.press('Escape');
    await thrownAway();
    await held();
    await page.find('button', 'Cancelar a resposta');
    await page.type('Oi');
    assert.equal(
      await page.run(() => (document.activeElement as HTMLInputElement).value),
      'Oi',
    );
    await page.press('Control', 'a');
    await page.press('Delete');
    await page.press('Escape');
    await page.gone('button', 'Cancelar a resposta');

    // While the microphone opens: it is closed as soon as it comes.
    await page.run(() => {
      const { getUserMedia } = MediaDevices.prototype;
      MediaDevices.prototype.getUserMedia = async function (asked) {
        await new Promise((give) => Object.assign(window, { give }));
        MediaDevices.prototype.getUserMedia = getUserMedia;
        return this.getUserMedia(asked);
      };
    });
    const asked = (await microphones(page)).length;
    await page.click('button', 'Gravar áudio');
    await says(page, 'Abrindo o microfone');
    await page.press('Escape');
    await thrownAway();
    await page.run(() => (window as unknown as { give: () => void }).give());
    await until(
      'the microphone that came late',
      async () => (await microphones(page)).length > asked,
    );
    await until(
      'it to be free',
      async () => !(await microphones(page)).includes(true),
    );

    // What is open over the chat takes the key first, and a held one goes no further.
    await record();
    await page.rightClick(await wordsOf(page, 'Que horas você chega?'));
    await page.find('menuitem', 'Responder');
    await page.press('Escape');
    await page.gone('menuitem', 'Responder');
    await held();
    await stays();
    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    await stays();
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');
    await stays();
    // Beside the chat too, with the keyboard in the bar.
    await page.resize(1400, 900);
    await page.click('button', 'Capitão Cenoura');
    await page.find('region', 'Dados do contato');
    await page.click('button', 'Continuar gravando');
    await page.press('Escape');
    await page.gone('region', 'Dados do contato');
    await stays();
    await page.rightClick(await wordsOf(page, 'Que horas você chega?'));
    await page.click('menuitem', 'Selecionar');
    await until('the choice', async () => !(await bar()));
    await page.press('Escape');
    await stays();

    // Paused, and with the keyboard nowhere, after a click on the messages.
    await page.clickOn(await wordsOf(page, 'Que horas você chega?'));
    await page.press('Escape');
    await thrownAway();

    await openChat(page, 'Clube do Balão');
    await stays();
    assert.ok((await time(page)) >= 1);

    // An open photo closes, and only the next Esc is for the recording.
    const row = await goTo(page, 'Mostruário de Mensagens', 'Uma foto com');
    await record();
    await page.click('button', 'Abrir a foto', row);
    await page.find('dialog', 'Foto');
    await page.press('Escape');
    await page.gone('dialog', 'Foto');
    await stays();
    await page.press('Escape');
    await thrownAway();
    assert.deepEqual(account.actions, []);
  },
);

scenario(
  'the noise is taken out of the next voice message once the settings say so',
  async (world) => {
    // Raised, both would be as high as a bar goes.
    writeFileSync(world.preferences, '{ "recordingVolume": 0 }', {
      mode: 0o600,
    });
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
  'a voice message goes as loud as the settings say, all of it, and never over the ceiling',
  async (world) => {
    const page = await world.open();
    const [account] = world.accounts;
    // An invented voice in syllables, in a room with a little noise, as loud as `level` in dB.
    await page.run(() => {
      const seen = Object.assign(window, {
        level: -40,
        files: [] as Blob[],
        /** What came each time that the microphone was open, before the volume. */
        came: [] as number[][],
        /** The highest that went to the encoder. */
        most: 0,
      });
      MediaDevices.prototype.getUserMedia = () => {
        const context = new AudioContext();
        const end = context.createMediaStreamDestination();
        const buffer = context.createBuffer(1, 48_000 * 0.3, 48_000);
        const sound = buffer.getChannelData(0);
        for (let at = 0; at < sound.length; at++)
          if (at < 48_000 * 0.2)
            for (const part of [1, 2, 3, 4, 5])
              sound[at]! +=
                Math.sin((2 * Math.PI * 140 * part * at) / 48_000) / part;
        const power = sound.reduce((sum, one) => sum + one * one, 0);
        const loud = 10 ** (seen.level / 20) / Math.sqrt(power / sound.length);
        for (let at = 0; at < sound.length; at++)
          sound[at] = sound[at]! * loud + (Math.random() - 0.5) / 5000;
        const voice = new AudioBufferSourceNode(context, {
          buffer,
          loop: true,
        });
        voice.connect(end);
        voice.start();
        // Many of these at once would be too much for a busy machine.
        const [track] = end.stream.getTracks();
        const stop = track!.stop.bind(track);
        track!.stop = () => {
          stop();
          void context.close();
        };
        return Promise.resolve(end.stream);
      };
      // Each 20 ms with sound that came from the microphone, and that went to the encoder.
      const blocks = { heard: 0, kept: 0 };
      Object.assign(window, { blocks });
      window.AudioWorkletNode = class extends AudioWorkletNode {
        constructor(...given: ConstructorParameters<typeof AudioWorkletNode>) {
          super(...given);
          if (given[1] !== 'tap') return;
          const came: number[] = [];
          seen.came.push(came);
          this.port.addEventListener('message', ({ data }) => {
            if (data?.some(Boolean)) blocks.heard++;
            came.push(...(data ?? []));
          });
        }
      };
      const { encode } = AudioEncoder.prototype;
      AudioEncoder.prototype.encode = function (sound) {
        const samples = new Float32Array(sound.numberOfFrames);
        sound.copyTo(samples, { planeIndex: 0 });
        if (samples.some(Boolean)) blocks.kept++;
        for (const one of samples)
          seen.most = Math.max(seen.most, Math.abs(one));
        return encode.call(this, sound);
      };
      const { createObjectURL } = URL;
      URL.createObjectURL = (blob: Blob) => {
        if (blob.type.startsWith('audio/ogg')) seen.files.push(blob);
        return createObjectURL(blob);
      };
    });
    await openChat(page, 'Capitão Cenoura');
    /**
     * Records in two parts, and sends it. In dB: how much louder than what came from the microphone
     * the file is, in its first syllable and in all of it, and how loud it is. Then its highest before Opus, and the
     * middle of the waveform, from 0 to 100.
     */
    const record = async (level: number) => {
      const sent = account.actions.length;
      await page.run(
        (level) => Object.assign(window, { level, most: 0 }) && null,
        level,
      );
      await page.click('button', 'Gravar áudio');
      await reaches(page, 1);
      await page.click('button', 'Pausar');
      await page.click('button', 'Continuar gravando');
      await reaches(page, 2);
      await page.click('button', 'Pausar');
      await page.click('button', 'Ouvir');
      await page.find('button', 'Parar de ouvir');
      await page.run(() => {
        const seen = window as unknown as {
          files: Blob[];
          came: number[][];
          most: number;
          heard?: number[];
          file: string;
        };
        delete seen.heard;
        void (async () => {
          const file = await seen.files.at(-1)!.arrayBuffer();
          seen.file = btoa(String.fromCharCode(...new Uint8Array(file)));
          const sound = await new OfflineAudioContext(
            1,
            1,
            48_000,
          ).decodeAudioData(file);
          const all = sound.getChannelData(0);
          const loud = (some: Float32Array | number[]) =>
            10 *
            Math.log10(
              [...some].reduce((sum, one) => sum + one * one, 0) / some.length,
            );
          const syllable = 48_000 * 0.3;
          // Its two parts: the settings listened before.
          const came = seen.came.slice(-2).flat();
          seen.heard = [
            loud(all.slice(0, syllable)) - loud(came.slice(0, syllable)),
            loud(all) - loud(came),
            loud(all),
            seen.most,
          ];
        })();
      });
      const heard = await until('the file to be read', () =>
        page.run(
          () => (window as unknown as { heard?: number[] }).heard ?? null,
        ),
      );
      await page.click('button', 'Enviar');
      await until('it to leave', () => account.actions.length > sent);
      await page.find('textbox', 'Mensagem');
      const bars = Buffer.from(
        String(account.actions.at(-1)!.waveform),
        'base64',
      );
      const middle = bars.reduce((sum, one) => sum + one, 0) / bars.length;
      return [...heard, middle] as [number, number, number, number, number];
    };
    /** Nothing is left behind where a part ends. */
    const whole = async () => {
      const { heard, kept } = await page.run(
        () =>
          (window as unknown as { blocks: { heard: number; kept: number } })
            .blocks,
      );
      assert.ok(heard > 0);
      assert.equal(kept, heard);
    };
    const near = (one: number, other: number) => Math.abs(one - other) < 1;
    // Without anything chosen, 20 dB more.
    const quiet = await record(-40);
    await whole();
    // Once in CI the file came 3 dB louder than asked, though its peak before Opus was normal. The
    // next time, it is here.
    const file = await page.run(
      () => (window as unknown as { file: string }).file,
    );
    assert.ok(near(quiet[0], 20) && near(quiet[1], 20), `${quiet}\n${file}`);
    const loud = await record(-18);
    await whole();
    // Sent while the person still speaks, without a pause.
    await page.click('button', 'Gravar áudio');
    await reaches(page, 1);
    await page.click('button', 'Enviar');
    await until('it to leave', () => account.actions.length > 2);
    await page.find('textbox', 'Mensagem');
    await whole();
    assert.ok(loud[2] > -14 && loud[3] < 0.71, `${loud}`);

    await page.press('Control', ',');
    await page.click('button', 'Áudio');
    await page.click('slider', 'Volume da gravação');
    const meter = () =>
      page.run(() =>
        Number(document.querySelector('[role=meter]')!.ariaValueNow),
      );
    await page.press('End');
    await until('a high level', async () => (await meter()) > 16);
    await page.press('Home');
    await until('a lower level', async () => (await meter()) < 16);
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    const asItIs = await record(-40);
    assert.ok(near(asItIs[0], 0) && near(asItIs[1], 0), `${asItIs}`);
    assert.ok(quiet[4] > asItIs[4] + 25, `${quiet[4]} and ${asItIs[4]}`);
  },
  { actions: ['send-media', 'send-media', 'send-media', 'send-media'] },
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
      'Não enviada: esta conta precisa ser atualizada para enviar mensagens de voz.',
    );
    assert.equal(account.actions.length, 1);
    // It is nowhere else: another chat, and closing the app, say that it is here.
    await openChat(page, 'Clube do Balão');
    await findChat(page, /^Capitão Cenoura.*Não enviada:.*Áudio/);
    await world.pressClose();
    await page.see('Áudio por enviar. Feche de novo');
    await openChat(page, 'Capitão Cenoura');
    await account.order('normal');
    await page.click('button', 'Tentar de novo');
    await delivered(page);
    assert.equal(account.actions.length, 2);
  },
  { actions: ['send-media'] },
);
