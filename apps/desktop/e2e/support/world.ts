import {
  accessSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Account } from './account.ts';
import { Newcomer } from './newcomer.ts';
import { Page } from './page.ts';
import { Processes } from './processes.ts';
import { answerDialog, askToClose, film } from './screen.ts';
import { until } from './until.ts';
import { Visits } from './visits.ts';

const target = resolve(
  import.meta.dirname,
  '../..',
  process.env.CARGO_TARGET_DIR ?? 'target',
);
const app = join(target, 'release/whatscli-desktop');
const server = join(target, 'debug/fictional-server');
const unused = [
  // Audio plays without a sound, also on a machine that has speakers.
  'alsasink',
  'pulsesink',
  'pipewiresink',
  'jackaudiosink',
  'osssink',
  'oss4sink',
  'openalsink',
  // CI has nothing that decodes H.264, so an MP4 plays nowhere.
  'avdec_h264',
  'openh264dec',
  'nvh264dec',
  'vah264dec',
  'vaapih264dec',
  'vulkanh264dec',
  'v4l2slh264dec',
];
const driver = process.env.WEBKIT_WEBDRIVER ?? '/usr/bin/WebKitWebDriver';

function check(file: string, help: string): void {
  try {
    accessSync(file);
  } catch {
    throw new Error(`${file} is missing: ${help}`);
  }
}

/** Again at the end of the process, for a test that was stopped. */
const remove = (root: string): void =>
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

type Settings = { name: string; expectAccount: string; dataDir: string };

/**
 * The built app in a screen of its own, over two invented accounts. A third one is in its
 * settings, with a directory and no runtime. Nothing here can reach a real account: the home
 * directory and every path are inside a temporary directory, which goes at the end.
 */
export class World {
  readonly accounts: readonly [Account, Account];
  readonly stopped = 'Papelaria Exemplo';
  /** The account that the app can add, which then is the second one. */
  readonly newcomer: Newcomer;
  private readonly root: string;
  private readonly processes: Processes;
  private window: Page | null = null;
  private driver = '';
  private display = '';
  /** The folder of the downloads, where the system's dialog saves too, unless the person goes elsewhere. */
  private readonly folder: string;

  private constructor(
    root: string,
    processes: Processes,
    accounts: readonly [Account, Account],
  ) {
    this.root = root;
    this.folder = join(root, 'Downloads');
    this.processes = processes;
    this.accounts = accounts;
    this.newcomer = new Newcomer(root, accounts[1]);
  }

  /** The accounts are there, and the app is not open yet. */
  static async start(): Promise<World> {
    if (process.platform !== 'linux')
      throw new Error('Only Linux has a WebDriver for this app.');
    check(app, 'run `pnpm e2e:build`');
    check(server, 'run `pnpm e2e:build`');
    check(driver, 'install `webkit2gtk-driver`, or set WEBKIT_WEBDRIVER');
    // Short on purpose: a socket path must fit in 100 bytes.
    const root = mkdtempSync(join(tmpdir(), 'wn-e2e-'));
    const processes = new Processes();
    process.once('exit', () => remove(root));
    try {
      const runtime = processes.start(server, [`${root}/s`], {});
      await until('the fictional server', () =>
        runtime.output().includes('Two invented accounts'),
      );
      const served = JSON.parse(readFileSync(`${root}/s/accounts.json`, 'utf8'))
        .accounts as [Settings, Settings];
      const visits = new Visits();
      const accounts = [
        new Account(1, served[0], `${root}/1`, runtime, visits),
        new Account(2, served[1], `${root}/2`, runtime, visits),
      ] as const;
      for (const account of accounts) await account.up();
      return new World(root, processes, accounts);
    } catch (error) {
      processes.end();
      remove(root);
      throw new Error(`The test could not start\n${processes.log}`, {
        cause: error,
      });
    }
  }

  /** Where the app keeps what was chosen in the settings. */
  get preferences(): string {
    return join(this.root, 'preferences.json');
  }

  /** What the app keeps of what was written and did not go, and who may read it. */
  get drafts(): { text: string; mode: number } {
    const path = join(this.root, 'drafts.json');
    if (!existsSync(path)) return { text: '', mode: 0 };
    return {
      text: readFileSync(path, 'utf8'),
      mode: statSync(path).mode & 0o777,
    };
  }

  /** The accounts file, which the app changes too. */
  get listed(): Record<string, unknown>[] {
    const text = readFileSync(join(this.root, 'accounts.json'), 'utf8');
    return JSON.parse(text).accounts;
  }

  /** Where the app keeps the key of Groq. */
  get groqKey(): string {
    return join(this.root, 'groq.key');
  }

  /** The person changes the whole desktop to dark or light, also with the app open. */
  desktop(scheme: 'prefer-dark' | 'prefer-light'): void {
    const folder = join(this.root, 'config/glib-2.0/settings');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(folder, 'keyfile'),
      `[org/gnome/desktop/interface]\ncolor-scheme='${scheme}'\n`,
    );
  }

  get hasGroqKey(): boolean {
    return existsSync(this.groqKey);
  }

  /** Where the app keeps the chats that were snoozed. */
  get snoozed(): string {
    return join(this.root, 'snoozed.json');
  }

  /** The addresses that the app gave to the browser. */
  get opened(): string[] {
    const file = join(this.root, 'opened');
    return existsSync(file)
      ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
      : [];
  }

  /** Opens the app and waits for the chats of the first account, which can be the only one. */
  async open({ alone = false } = {}): Promise<Page> {
    const { root, processes } = this;
    const stopped = join(root, '3');
    mkdirSync(stopped, { mode: 0o700 });
    mkdirSync(this.folder);
    writeFileSync(join(root, 'accounts.json'), this.settings(stopped, alone), {
      mode: 0o600,
    });
    const screen = processes.start(
      'Xvfb',
      ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'],
      { PATH: process.env.PATH },
    );
    const display = await until(
      'the screen',
      () => /^(\d+)\n/.exec(screen.output())?.[1],
    );
    this.display = display;
    // Nothing that a test clicks reaches the browser of who runs it.
    const tools = join(root, 'bin');
    mkdirSync(tools);
    writeFileSync(
      join(tools, 'xdg-open'),
      `#!/bin/sh\nprintf '%s\\n' "$@" >> '${root}/opened'\n`,
      { mode: 0o755 },
    );
    this.installCli(tools);
    const port = await freePort();
    processes.start(
      driver,
      [`--port=${port}`, '--host=127.0.0.1'],
      {
        PATH: `${tools}:${process.env.PATH}`,
        LANG: 'C.UTF-8',
        ...(process.env.TZ && { TZ: process.env.TZ }),
        HOME: root,
        TMPDIR: root,
        XDG_DATA_HOME: `${root}/data`,
        XDG_CACHE_HOME: `${root}/cache`,
        XDG_CONFIG_HOME: `${root}/config`,
        XDG_RUNTIME_DIR: root,
        DISPLAY: `:${display}`,
        GDK_BACKEND: 'x11',
        // What the desktop is set to, in a file of the test: see desktop().
        GSETTINGS_BACKEND: 'keyfile',
        // Without a desktop session, asking for its services takes 25 seconds to fail.
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${root}/no-bus`,
        GST_PLUGIN_FEATURE_RANK: unused.map((name) => `${name}:NONE`).join(),
        TAURI_WEBVIEW_AUTOMATION: 'true',
        WHATSCLI_DESKTOP_SETTINGS: `${root}/accounts.json`,
      },
      this.folder,
    );
    const url = `http://127.0.0.1:${port}`;
    await until(
      'the WebDriver',
      async () => (await fetch(`${url}/status`)).ok,
      undefined,
      /fetch failed/,
    );
    this.driver = url;
    this.window = await Page.open(this.driver, app);
    await this.window.find('option', /./);
    return this.window;
  }

  /** Closes the window, which ends the app, and opens it again as it was left. */
  async reopen(): Promise<Page> {
    await this.window!.close();
    this.window = await Page.open(this.driver, app);
    return this.window;
  }

  /**
   * Before any other in `PATH`, so that no test starts a real runtime. Its `start` only waits for
   * the one that the test plays.
   */
  private installCli(tools: string): void {
    const folder = join(this.root, 'cli');
    mkdirSync(join(folder, 'dist/src'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), '{"name":"whatscli-next"}');
    const script = join(folder, 'dist/src/cli.js');
    writeFileSync(script, '', { mode: 0o755 });
    symlinkSync(script, join(tools, 'whatscli'));
    writeFileSync(
      join(tools, 'node'),
      `#!/bin/sh
[ "$1" = --version ] && { echo v24.18.0; exit; }
[ "$2 $4" = "--data-dir start" ] || exit 1
umask 077 && mkdir -p "$3" && rm -f "$3/control.sock" && : > "$3/started"
while ! [ -S "$3/control.sock" ]; do sleep 0.05; done
rm "$3/started"
echo "{\\"ok\\":true,\\"pid\\":$(cat "$3/pid")}"
`,
      { mode: 0o755 },
    );
  }

  private settings(stopped: string, alone: boolean): string {
    const entry = (name: string, expectAccount: string, dataDir: string) => ({
      name,
      expectAccount,
      dataDir,
    });
    const accounts = [
      ...this.accounts.map(({ name, number, directory }) =>
        entry(name, number, directory),
      ),
      entry(this.stopped, '+12025550199', stopped),
    ];
    return JSON.stringify({
      accounts: alone ? accounts.slice(0, 1) : accounts,
    });
  }

  /** The person presses the close button of the window. The app can stay open. */
  async pressClose(): Promise<void> {
    await askToClose(this.display);
  }

  /** Looks at a part of the window, as it is drawn on the screen, until one look is enough. */
  film(
    box: Parameters<typeof film>[1],
    isEnough: Parameters<typeof film>[2],
  ): Promise<void> {
    return film(this.display, box, isEnough);
  }

  /** The person takes the name and the place that the system's dialog offers, or gives up. */
  async answerSave(key: 'Enter' | 'Escape'): Promise<void> {
    await answerDialog(this.display, 'Save File', key);
  }

  /** The files that the app wrote in the folder of the downloads, also hidden ones. */
  get saved(): { name: string; mode: number; text: string }[] {
    const names = readdirSync(this.folder);
    try {
      return names.map((name) => {
        const path = join(this.folder, name);
        const mode = statSync(path).mode & 0o777;
        return { name, mode, text: readFileSync(path, 'utf8') };
      });
    } catch (error) {
      // It took its own name meanwhile. One that stays without it is still seen.
      if (names.join() !== readdirSync(this.folder).join()) return this.saved;
      throw error;
    }
  }

  /** The person takes the folder of the downloads away. */
  dropDownloads(): void {
    rmSync(this.folder, { recursive: true });
  }

  /** What the programs wrote, and every command each account got. */
  get log(): string {
    const commands = this.accounts.map(
      ({ name, commands }) =>
        `${name}:\n${commands.map((command) => `  ${JSON.stringify(command)}\n`).join('')}`,
    );
    return `${this.processes.log}\n${commands.join('\n')}`;
  }

  /** Nothing when the app is not there: it may be what failed. */
  async screenshot(): Promise<Buffer | null> {
    return (await this.window?.screenshot().catch(() => null)) ?? null;
  }

  /** Closes the window as a person does, and then all the rest. */
  async close(): Promise<void> {
    try {
      await this.window?.close();
    } finally {
      this.window = null;
      this.processes.end();
      this.newcomer.down();
      for (const account of this.accounts) await account.down();
      remove(this.root);
    }
  }
}
