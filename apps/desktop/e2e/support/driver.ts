import { accessSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Processes } from './processes.ts';
import { until } from './until.ts';

const driver = process.env.WEBKIT_WEBDRIVER ?? '/usr/bin/WebKitWebDriver';

export function check(file: string, help: string): void {
  try {
    accessSync(file);
  } catch {
    throw new Error(`${file} is missing: ${help}`);
  }
}

export const checkDriver = (): void =>
  check(driver, 'install `webkit2gtk-driver`, or set WEBKIT_WEBDRIVER');

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

/** A screen of its own, and the WebDriver that opens the app there, with what both have in `env`. */
export async function startDriver(
  processes: Processes,
  root: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<{ url: string; display: string }> {
  const screen = processes.start(
    'Xvfb',
    ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'],
    { PATH: process.env.PATH },
  );
  const display = await until(
    'the screen',
    () => /^(\d+)\n/.exec(screen.output())?.[1],
  );
  const port = await freePort();
  processes.start(
    driver,
    [`--port=${port}`, '--host=127.0.0.1'],
    {
      LANG: 'C.UTF-8',
      ...(process.env.TZ && { TZ: process.env.TZ }),
      TMPDIR: root,
      XDG_RUNTIME_DIR: root,
      DISPLAY: `:${display}`,
      GDK_BACKEND: 'x11',
      // Without a desktop session, asking for its services takes 25 seconds to fail.
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${root}/no-bus`,
      TAURI_WEBVIEW_AUTOMATION: 'true',
      WHATSCLI_DESKTOP_SETTINGS: `${root}/accounts.json`,
      ...env,
    },
    cwd,
  );
  const url = `http://127.0.0.1:${port}`;
  await until(
    'the WebDriver',
    async () => (await fetch(`${url}/status`)).ok,
    undefined,
    /fetch failed/,
  );
  return { url, display };
}
