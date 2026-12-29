import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  findChat,
  fits,
  chooseAccount,
  draft,
  openChat,
  position,
  scrollUp,
  staysAt,
} from './support/conversation.ts';
import type { Page } from './support/page.ts';
import { scenario } from './support/scenario.ts';
import { until } from './support/until.ts';

const focused = (page: Page): Promise<string> =>
  page.run(() => document.activeElement!.tagName);

scenario(
  'the settings cover a conversation and give it back as it was',
  async (world) => {
    const page = await world.open();
    await page.resize(960, 640);
    await openChat(page, 'Capitão Cenoura');
    await page.type('um rascunho');
    await scrollUp(page, 200);
    const place = (await position(page))!;

    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    assert.deepEqual(await page.all('option', /./), []);
    // None of the keys of what is behind reach it.
    await page.type('/x');
    await page.press('Control', 'k');
    await page.press('Escape');
    await page.gone('dialog', 'Configurações');
    assert.equal(await draft(page), 'um rascunho');
    assert.equal(await focused(page), 'TEXTAREA');
    await staysAt(page, place);

    // By the mouse, from the list, which is on screen too.
    await page.run(() =>
      document.querySelector<HTMLElement>('#chats')!.focus(),
    );
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await page.click('button', 'Configurações');
    await page.gone('dialog', 'Configurações');
    assert.equal(await focused(page), 'DIV');
    assert.equal(await draft(page), 'um rascunho');
    await staysAt(page, place);

    // An account in the bar leaves them too.
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await chooseAccount(page, 'Todas as contas');
    await page.gone('dialog', 'Configurações');
    await page.find('option', /^Astronauta Pipoca/);
  },
);

scenario(
  'what is chosen in the settings shows at once and is kept, from a damaged file on',
  async (world) => {
    writeFileSync(world.preferences, '{ "color": ', { mode: 0o600 });
    const page = await world.open();
    await page.resize(960, 900);
    const kept = () =>
      JSON.parse(readFileSync(world.preferences, 'utf8')) as Record<
        string,
        unknown
      >;
    const keeps = (name: string, value: unknown) =>
      until(`${name} to be kept`, () => {
        try {
          return isDeepStrictEqual(kept()[name], value);
        } catch {
          return false;
        }
      });
    const height = () =>
      page.run(() => document.querySelector<HTMLElement>('.row')!.offsetHeight);
    const colorOf = (selector: string) =>
      page.run(
        (selector) =>
          getComputedStyle(document.querySelector(selector)!).backgroundColor,
        selector,
      );
    const tall = await height();
    await page.rightClick(await findChat(page, /^Clube do Balão/));
    await page.click('menuitem', 'Silenciar notificações');
    await page.find('radio', '8 horas');
    await page.press('Enter');
    await findChat(page, /^Clube do Balão .*Silenciada/);

    await page.click('button', 'Configurações');
    await page.click('button', 'Aparência');
    const green = await colorOf('.hops i');
    await page.click('radio', 'Violeta');
    await until(
      'the color to change',
      async () => (await colorOf('.hops i')) !== green,
    );
    await keeps('color', 'violet');
    assert.equal(statSync(world.preferences).mode & 0o777, 0o600);
    await page.click('radio', 'Oceano');
    await keeps('background', 'ocean');
    await page.click('switch', 'Desenho atrás das mensagens');
    await keeps('pattern', false);

    await page.click('radio', 'Soltas');
    await keeps('pace', 'loose');
    assert.equal(
      await page.run(() => document.documentElement.dataset.pace),
      'loose',
    );

    await page.click('radio', 'Compacta');
    await keeps('compact', true);

    // The keys of the list are the ones that the person chose.
    const keysOf = (what: string) =>
      page.run(
        (what) =>
          [...document.querySelectorAll('.shortcuts .option')]
            .find((row) => row.querySelector('.named')!.textContent === what)!
            .querySelector('.keys')!.textContent,
        what,
      );
    await page.click('button', 'Atalhos');
    assert.equal(await keysOf('Enviar'), 'Enter');
    assert.equal(await keysOf('Nova linha'), 'ShiftEnter');
    await page.click('button', 'Conversas');
    await page.click('radio', 'Pula linha');
    await keeps('enterSends', false);
    await page.click('button', 'Atalhos');
    assert.equal(await keysOf('Enviar'), 'CtrlEnter');
    assert.equal(await keysOf('Nova linha'), 'Enter');

    await page.click('button', 'Conversas');
    await page.click('button', 'Remover ❌');
    await keeps('emojiOwn', ['✅']);
    // The emoji open over the settings, and Escape is for them alone.
    await page.click('button', 'Adicionar emoji');
    await page.find('dialog', 'Emojis');
    await page.press('Escape');
    await page.gone('dialog', 'Emojis');
    await page.find('dialog', 'Configurações');

    await page.click('button', 'Notificações');
    await page.click('switch', 'Mostrar o texto da mensagem');
    await keeps('text', false);
    await page.click('switch', 'Silêncio todo dia');
    await keeps('quiet', true);
    await page.click('button', 'Reativar Clube do Balão');
    await page.gone('button', 'Reativar Clube do Balão');

    await page.click('button', 'Áudio');
    await page.click('switch', 'Reduzir o ruído ao gravar');
    await keeps('reduceNoise', true);
    await page.click('switch', 'Tirar o som das caixas ao gravar');
    await keeps('speakers', true);

    await page.press('Escape');
    await findChat(page, /^Clube do Balão/);
    assert.deepEqual(await page.all('option', /Silenciada/), []);
    await until('lower rows', async () => (await height()) < tall);
    // Nothing of a chat is in the file, and no runtime heard of it.
    assert.deepEqual(kept(), {
      color: 'violet',
      colors: {},
      background: 'ocean',
      pattern: false,
      compact: true,
      pace: 'loose',
      theme: 'dark',
      zoom: 100,
      notify: true,
      text: false,
      sound: true,
      groups: true,
      soundSent: false,
      quiet: true,
      quietFrom: 20,
      quietTo: 7,
      microphone: '',
      reduceNoise: true,
      speakers: true,
      voiceRate: '1',
      enterSends: false,
      spelling: true,
      smileys: true,
      photoQuality: 'standard',
      emojiUsed: [],
      emojiReacted: [],
      emojiOwn: ['✅'],
      emojiTones: {},
      agentsSeen: {},
    });
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);

scenario(
  'the hours of the silence move by the keys and by the mouse, past midday too',
  async (world) => {
    writeFileSync(world.preferences, '{ "quiet": true }', { mode: 0o600 });
    const page = await world.open();
    await page.resize(960, 900);
    const kept = () => JSON.parse(readFileSync(world.preferences, 'utf8'));
    const keeps = (name: string, value: number) =>
      until(`${name} to be kept`, () => {
        try {
          return kept()[name] === value;
        } catch {
          return false;
        }
      });
    await page.click('button', 'Configurações');
    await page.click('button', 'Notificações');
    // The section has the keyboard: six switches, the start of the silence, and its end.
    await page.find('slider', 'Fim do silêncio');
    for (let press = 0; press < 8; press++) await page.press('Tab');
    for (let press = 0; press < 2; press++) await page.press('PageUp');
    await keeps('quietTo', 13);
    const { hour, x, y } = await page.run(() => {
      const day = document.querySelector('.day')!.getBoundingClientRect();
      const night = document.querySelector('.silent')!.getBoundingClientRect();
      return {
        hour: day.width / 24,
        x: (night.left + night.right) / 2,
        y: (day.top + day.bottom) / 2,
      };
    });
    await page.point({ x, y });
    await page.point({ x, y }, 'down');
    await page.point({ x: x - 7 * hour, y });
    // Only where it is left is kept.
    assert.equal(kept().quietTo, 13);
    await page.point({ x: x - 7 * hour, y }, 'up');
    await keeps('quietTo', 6);
    assert.equal(kept().quietFrom, 13);
  },
);

scenario(
  'the window opens with the zoom that was kept, and another one leaves the list where it was',
  async (world) => {
    writeFileSync(world.preferences, '{ "zoom": 110 }', { mode: 0o600 });
    const page = await world.open();
    const width = () => page.run(() => innerWidth);
    assert.equal(await width(), Math.floor(960 / 1.1));
    // With keys, because the driver does not count the zoom in where it clicks.
    await page.press('Control', '1');
    await until('messages out of sight', () =>
      page.run(() => {
        const area = document.querySelector('.conversation .area');
        return !!area && area.scrollHeight > 2 * area.clientHeight;
      }),
    );
    // In the middle of a tall message: with its upper edge there, a pixel could show the one above.
    await page.run(() => {
      document.querySelector('.conversation .area')!.scrollTop -= 200;
    });
    await page.drawn();
    const place = (await position(page))!;
    /** Where a chat is, or the first one on screen, and what is between the rows and those above. */
    const rows = (key?: string) =>
      page.run((key) => {
        const { top } = document
          .querySelector('#chats')!
          .getBoundingClientRect();
        const drawn = [
          ...document.querySelectorAll<HTMLElement>('#chats .row'),
        ];
        const row = drawn.find(({ dataset }) => dataset.key === key);
        const first =
          row ?? drawn.find((row) => row.getBoundingClientRect().top >= top);
        return {
          key: first!.dataset.key!,
          top: first!.getBoundingClientRect().top - top,
          apart: drawn
            .filter((row) => row.previousElementSibling)
            .map(
              (row) =>
                row.getBoundingClientRect().top -
                row.previousElementSibling!.getBoundingClientRect().bottom,
            ),
        };
      }, key);
    await page.run(() => {
      document.querySelector('#chats')!.scrollTop = 600;
    });
    await page.drawn();
    const before = await rows();
    for (const [key, zoom] of [
      ['=', 125],
      ['+', 150],
      ['0', 100],
      ['-', 90],
    ] as const) {
      await page.press('Control', key);
      await until(
        `a zoom of ${zoom}%`,
        async () => (await width()) === Math.floor(96_000 / zoom),
      );
      await until(`the list where it was, at ${zoom}%`, async () => {
        const { key, top, apart } = await rows(before.key);
        return (
          key === before.key &&
          // A list of another width can give one of the rows on screen a line more.
          Math.abs(top - before.top) < 30 &&
          apart.length > 0 &&
          apart.every((space) => Math.abs(space) < 1)
        );
      });
      assert.equal(
        JSON.parse(readFileSync(world.preferences, 'utf8')).zoom,
        zoom,
      );
    }
    // A narrower chat has lower photos, so the one before can show over it.
    const after = (await position(page, place.key))!;
    assert.ok(
      Math.abs(after.bottom - place.bottom) < 100,
      JSON.stringify([place, after]),
    );
  },
);

scenario(
  'the settings of the sound listen only while they are on screen, and keep the microphone by its name',
  async (world) => {
    const page = await world.open();
    await page.run(() => {
      const given: MediaStreamTrack[] = [];
      const asked: unknown[] = [];
      Object.assign(window, { given, asked });
      const device = (label: string) => ({
        kind: 'audioinput',
        label,
        deviceId: `id de ${label}`,
      });
      MediaDevices.prototype.enumerateDevices = () =>
        Promise.resolve([
          device('Microfone da Mesa'),
          device('Fone Exemplo'),
        ] as MediaDeviceInfo[]);
      MediaDevices.prototype.getUserMedia = (wanted) => {
        asked.push(wanted?.audio);
        const context = new AudioContext();
        const end = context.createMediaStreamDestination();
        const tone = new OscillatorNode(context, { frequency: 330 });
        tone.connect(end);
        tone.start();
        given.push(...end.stream.getTracks());
        return Promise.resolve(end.stream);
      };
    });
    const live = () =>
      page.run(
        () =>
          (window as unknown as { given: MediaStreamTrack[] }).given.filter(
            ({ readyState }) => readyState === 'live',
          ).length,
      );
    const choose = (name: string) =>
      page.run((name) => {
        const list = document.querySelector<HTMLSelectElement>(
          'select[aria-label="Microfone que grava"]',
        )!;
        list.value = name;
        list.dispatchEvent(new Event('change', { bubbles: true }));
      }, name);
    const kept = (name: string, value: unknown) =>
      until(`${name} to be kept`, () => {
        try {
          return (
            JSON.parse(readFileSync(world.preferences, 'utf8'))[name] === value
          );
        } catch {
          return false;
        }
      });

    await page.press('Control', ',');
    await page.find('dialog', 'Configurações');
    assert.equal(await live(), 0);
    await page.click('button', 'Áudio');
    await until('the level', () =>
      page.run(
        () => Number(document.querySelector('[role=meter]')!.ariaValueNow) > 9,
      ),
    );
    assert.equal(await live(), 1);
    await until('the names', () =>
      page.run(
        () => document.querySelectorAll('.settings option').length === 3,
      ),
    );
    await choose('Fone Exemplo');
    await kept('microphone', 'Fone Exemplo');
    await until('the chosen one to be asked for', () =>
      page.run(
        () =>
          JSON.stringify(
            (window as unknown as { asked: unknown[] }).asked.at(-1),
          ) ===
          '{"echoCancellation":false,"deviceId":{"exact":"id de Fone Exemplo"}}',
      ),
    );
    await page.click('radio', '1,5×');
    await kept('voiceRate', '1.5');
    await until(
      'only the chosen one to listen',
      async () => (await live()) === 1,
    );

    // Nor in a window that nobody sees.
    const hide = (hidden: boolean) =>
      page.run((hidden) => {
        Object.defineProperty(document, 'hidden', {
          value: hidden,
          configurable: true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await hide(true);
    await until('nothing to listen', async () => (await live()) === 0);
    await hide(false);
    await until('it to listen again', async () => (await live()) === 1);

    // Another section, or the sections over it in a small window, and nothing listens.
    await page.click('button', 'Aparência');
    await until('nothing to listen', async () => (await live()) === 0);
    await page.click('button', 'Áudio');
    await until('it to listen again', async () => (await live()) === 1);
    await page.resize(480, 640);
    await fits(page);
    await page.click('button', 'Voltar');
    await page.find('button', 'Atalhos');
    await fits(page);
    await until('nothing to listen', async () => (await live()) === 0);

    // Why there is no microphone comes late, and moves nothing that can be clicked meanwhile.
    await page.click('button', 'Áudio');
    await until('it to listen again', async () => (await live()) === 1);
    const places = () =>
      page.run(() =>
        [...document.querySelectorAll('.body > *')].map(
          (option) => option.getBoundingClientRect().top,
        ),
      );
    const before = await places();
    assert.ok(before.length > 5);
    await page.run(() => {
      MediaDevices.prototype.getUserMedia = () =>
        Promise.reject(new DOMException('', 'NotFoundError'));
    });
    await choose('Microfone da Mesa');
    await page.see('Nenhum microfone encontrado.');
    assert.deepEqual(await places(), before);
  },
);
