import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import {
  findChat,
  chooseAccount,
  draft,
  fits,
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

    // By the mouse, from the search, which is on screen too.
    await page.click('combobox', 'Pesquisar conversas e mensagens');
    await page.click('button', 'Configurações');
    await page.find('dialog', 'Configurações');
    await page.click('button', 'Configurações');
    await page.gone('dialog', 'Configurações');
    assert.equal(await focused(page), 'INPUT');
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
          return kept()[name] === value;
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
    const green = await colorOf('.sample .own');
    await page.click('radio', 'Violeta');
    await until(
      'the sample to change',
      async () => (await colorOf('.sample .own')) !== green,
    );
    await keeps('color', 'violet');
    assert.equal(statSync(world.preferences).mode & 0o777, 0o600);
    await page.click('switch', 'Desenho no fundo da conversa');
    await keeps('pattern', false);

    await page.click('radio', 'Solto');
    await keeps('pace', 'loose');
    assert.equal(
      await page.run(() => document.documentElement.dataset.pace),
      'loose',
    );

    await page.click('button', 'Lista');
    await page.click('radio', 'Compacta');
    await keeps('compact', true);

    await page.click('button', 'Notificações');
    await page.click('switch', 'Mostrar o texto da mensagem');
    await keeps('text', false);
    await page.click('switch', 'Horário de silêncio');
    await keeps('quiet', true);
    await page.click('button', 'Reativar Clube do Balão');
    await page.gone('button', 'Reativar Clube do Balão');

    await page.click('button', 'Áudio');
    await page.click('switch', 'Reduzir o ruído ao gravar');
    await keeps('reduceNoise', true);

    await page.press('Escape');
    await findChat(page, /^Clube do Balão/);
    assert.deepEqual(await page.all('option', /Silenciada/), []);
    await until('lower rows', async () => (await height()) < tall);
    // Nothing of a chat is in the file, and no runtime heard of it.
    assert.deepEqual(kept(), {
      color: 'violet',
      colors: {},
      pattern: false,
      compact: true,
      pace: 'loose',
      notify: true,
      text: false,
      sound: true,
      groups: true,
      quiet: true,
      quietFrom: 20,
      quietTo: 7,
      microphone: '',
      reduceNoise: true,
      voiceRate: '1',
    });
    for (const { actions } of world.accounts) assert.deepEqual(actions, []);
  },
);

/** The color that a part of the screen has, as it is drawn. */
const paint = (page: Page, selector: string): Promise<string> =>
  page.run(
    (selector) =>
      getComputedStyle(document.querySelector(selector)!).backgroundColor,
    selector,
  );

/** The color that a part of the screen has for its own things. */
const mainOf = (page: Page, selector: string): Promise<string | null> =>
  page.run((selector) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--main)';
    document.querySelector(selector)?.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color || null;
  }, selector);

scenario(
  'each account has its color, and in "Todas" the open chat has that of its account',
  async (world) => {
    const [first, second] = world.accounts;
    await first.receive('Vera', 'Oi, livraria!');
    await second.receive('Vera', 'Oi, oficina!');
    // One color is of an account that the app does not have.
    writeFileSync(
      world.preferences,
      JSON.stringify({ color: 'green', colors: { '12025550177': 'sand' } }),
      { mode: 0o600 },
    );
    const page = await world.open();
    await page.resize(1100, 900);
    const [green, pink, violet] = [
      'rgb(33, 192, 99)',
      'rgb(244, 114, 168)',
      'rgb(167, 139, 250)',
    ];
    const choose = async (name: string, color: string) => {
      const settings = await page.find('dialog', 'Configurações');
      await page.click('button', new RegExp(`^${name}`), settings);
      const colors = await page.find('radiogroup', `Cor de ${name}`);
      await page.click('radio', color, colors);
    };
    await page.click('button', 'Configurações');
    await page.click('button', 'Contas');
    await choose(first.name, 'Rosa');
    await choose(second.name, 'Violeta');
    await until('both to be kept', () => {
      try {
        const { colors } = JSON.parse(
          readFileSync(world.preferences, 'utf8'),
        ) as { colors: Record<string, string> };
        return Object.values(colors).sort().join() === 'pink,sand,violet';
      } catch {
        return false;
      }
    });
    await page.press('Escape');

    // The whole app has the color of the account, from the moment it is chosen.
    await openChat(page, 'Clube do Balão');
    assert.equal(await mainOf(page, '.conversation'), pink);
    const at = await page.run(async (name) => {
      const button = [
        ...document.querySelectorAll<HTMLElement>('.account'),
      ].find(({ title }) => title.startsWith(name))!;
      button.click();
      // What React does before anything is drawn.
      await Promise.resolve();
      const { backgroundColor } = getComputedStyle(
        document.querySelector('.filters [aria-pressed=true]')!,
      );
      const { outlineColor } = getComputedStyle(button.querySelector('.tile')!);
      return { backgroundColor, outlineColor };
    }, second.name);
    assert.equal(at.outlineColor, violet);
    const chosen = at.backgroundColor;

    // All of them: the color of the app, but in the open chat and what opens over it.
    await chooseAccount(page, 'Todas as contas');
    await until(
      'the color of the app',
      async () =>
        (await paint(page, '.filters [aria-pressed=true]')) !== chosen,
    );
    const ofApp = await paint(page, '.filters [aria-pressed=true]');
    assert.equal(await paint(page, '.account-all .unread'), green);
    for (const [{ name }, color] of [
      [first, pink],
      [second, violet],
    ] as const) {
      await page.click(
        'option',
        new RegExp(`^Vera dos Dois Balcões .*${name}\\b`),
      );
      await until(
        `the color of ${name}`,
        async () => (await mainOf(page, '.conversation')) === color,
      );
      assert.notEqual(await paint(page, '.row[aria-selected=true]'), ofApp);
      assert.equal(await paint(page, '.filters [aria-pressed=true]'), ofApp);
      await page.click('button', 'Anexar');
      await page.find('menuitem', /./);
      assert.equal(await mainOf(page, '.menu'), color);
      await page.press('Escape');
    }
    assert.equal(await paint(page, '.row[aria-selected=true]'), chosen);

    // Back to the color of the app, which it then follows.
    await page.click('button', 'Configurações');
    await page.click('button', 'Contas');
    await choose(second.name, 'Igual a Todas');
    await page.press('Escape');
    await until(
      'the color of the app in the chat',
      async () => (await mainOf(page, '.conversation')) === green,
    );
  },
);

scenario(
  'an account alone has the color of the app, and one line to choose it',
  async (world) => {
    const [{ number }] = world.accounts;
    writeFileSync(
      world.preferences,
      JSON.stringify({ colors: { [number.replace(/\D/g, '')]: 'pink' } }),
      { mode: 0o600 },
    );
    const page = await world.open({ alone: true });
    await page.click('button', 'Configurações');
    await page.find('radiogroup', 'Cor do app');
    assert.equal((await page.all('radio', 'Rosa')).length, 1);
    await page.click('radio', 'Violeta');
    await until(
      'the app to be violet',
      async () =>
        (await page.run(() =>
          document.documentElement.style.getPropertyValue('--main'),
        )) === 'var(--choice-violet)',
    );
  },
);

scenario(
  'in the smallest window, the settings show the sections or one of them',
  async (world) => {
    const page = await world.open();
    await page.resize(480, 640);
    await page.click('button', 'Configurações');
    await page.find('button', 'Atalhos');
    assert.deepEqual(await page.all('region', 'Aparência'), []);
    await fits(page);
    await page.click('button', 'Notificações');
    await page.find('region', 'Notificações');
    assert.deepEqual(await page.all('button', 'Atalhos'), []);
    await fits(page);
    await page.click('button', 'Voltar');
    await page.find('button', 'Atalhos');
    await page.press('Escape');
    await page.find('option', /./);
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
      page.run(() => document.querySelectorAll('.level .lit').length > 9),
    );
    assert.equal(await live(), 1);
    await until('the names', () =>
      page.run(
        () => document.querySelectorAll('.option select option').length === 3,
      ),
    );
    await choose('Fone Exemplo');
    await kept('microphone', 'Fone Exemplo');
    await until('the chosen one to be asked for', () =>
      page.run(
        () =>
          JSON.stringify(
            (window as unknown as { asked: unknown[] }).asked.at(-1),
          ) === '{"deviceId":{"exact":"id de Fone Exemplo"}}',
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
    await page.click('button', 'Lista');
    await until('nothing to listen', async () => (await live()) === 0);
    await page.click('button', 'Áudio');
    await until('it to listen again', async () => (await live()) === 1);
    await page.resize(480, 640);
    await page.click('button', 'Voltar');
    await until('nothing to listen', async () => (await live()) === 0);
  },
);
