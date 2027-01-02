/**
 * The app that `pnpm app:bundle` makes, with the real runtime, on a computer that has neither
 * whatscli-next nor Node.js for it: an empty `PATH` and an empty home. Linux uses the window. macOS
 * has no WebDriver for it, so there the runtime and its log say what the app did.
 *
 * The app starts a runtime as always, with a network, so this keeps the network away: on macOS by
 * itself, and on Linux it asks to be run without one (see `README.md`).
 *
 * `WHATSCLI_APP` names another `.app` to use, as `pnpm app:release` does with the signed one.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import { check, checkDriver, startDriver } from './support/driver.ts';
import { Page } from './support/page.ts';
import { Processes } from './support/processes.ts';
import { askToClose } from './support/screen.ts';
import { until } from './support/until.ts';

const runFile = promisify(execFile);
const isMac = process.platform === 'darwin';
const desktop = resolve(import.meta.dirname, '..');
const repository = resolve(desktop, '../..');
const given = process.env.WHATSCLI_APP;
const app = given
  ? join(resolve(given), 'Contents')
  : join(
      resolve(desktop, process.env.CARGO_TARGET_DIR ?? 'target'),
      'release/bundle',
      isMac ? 'macos/WhatsNext.app/Contents' : 'linux',
    );
const executable = join(app, isMac ? 'MacOS' : 'bin', 'whatscli-desktop');
const inside = join(app, isMac ? 'Resources' : 'lib/WhatsNext', 'runtime');
const number = '12025550199';

type Status = { running: boolean; pid: number };

/** Everything that a database has room for: each column of each table, and each index. */
const shapeOf = (path: string): string[] => {
  const db = new DatabaseSync(path, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT m.type||' '||m.name||' '||ifnull(c.name,'') AS one
        FROM sqlite_master m LEFT JOIN pragma_table_info(m.name) c`,
    )
    .all();
  db.close();
  return rows.map(({ one }) => String(one));
};

/**
 * An invented account that was paired once, in the settings of the app, with one chat. With `old`,
 * its database is that of an older version.
 */
async function place(context: TestContext, old = false) {
  check(executable, 'run `pnpm app:build && pnpm app:bundle`');
  // Short: the path of a socket must fit in 100 bytes.
  const root = realpathSync(
    mkdtempSync(join(isMac ? '/tmp' : tmpdir(), 'wb-')),
  );
  const data = join(root, '1');
  const home = join(root, 'home');
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(home);
  const cli = async (
    [node, script]: [string, string],
    ...args: string[]
  ): Promise<Record<string, unknown>> => {
    const { stdout } = await runFile(
      node,
      [script, '--data-dir', data, ...args],
      { env: { HOME: home }, timeout: 20_000 },
    );
    return JSON.parse(stdout);
  };
  const own: [string, string] = [join(inside, 'node'), join(inside, 'cli.js')];
  const processes = new Processes();
  context.after(async () => {
    processes.end();
    // Nothing of a test that failed stays on.
    await cli(own, 'stop').catch(() => null);
    const log = join(data, 'daemon.log');
    // Its types do not have it yet.
    if (!(context as { passed?: boolean }).passed)
      context.diagnostic(
        `${processes.log}\n${existsSync(log) ? readFileSync(log, 'utf8') : 'The runtime never started'}`,
      );
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const built = join(repository, 'dist/src');
  const { Store } = await import(join(built, 'store.js'));
  const { sqliteAuth } = await import(join(built, 'auth.js'));
  const now = old ? join(root, 'now') : data;
  const store = new Store(now);
  sqliteAuth(store).save({
    me: { id: `${number}:7@s.whatsapp.net`, lid: '123450001:7@lid' },
    account: {
      details: Buffer.from('fictional'),
      deviceSignature: Buffer.from('fictional'),
    },
  });
  const jid = '12025550101@s.whatsapp.net';
  store.observeContact({ id: jid, name: 'Dona Marmota' }, 'contacts.upsert');
  store.observeMessage({
    key: { remoteJid: jid, id: 'FICTIONAL-1', fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'Bom dia do banco inventado' },
  });
  const auth = store.db
    .prepare("SELECT id, json FROM values_store WHERE category='auth'")
    .all() as { id: string; json: string }[];
  store.close();
  if (old) {
    const path = join(data, 'probe.sqlite');
    writeFileSync(path, '', { mode: 0o600 });
    const db = new DatabaseSync(path);
    const from = join(import.meta.dirname, 'support/old-database.sql');
    db.exec(readFileSync(from, 'utf8'));
    for (const { id, json } of auth)
      db.prepare("INSERT INTO values_store VALUES ('auth',?,?)").run(id, json);
    db.close();
  }
  writeFileSync(
    join(root, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { name: 'Loja Exemplo', expectAccount: `+${number}`, dataDir: data },
      ],
    }),
    { mode: 0o600 },
  );
  return {
    root,
    home,
    processes,
    cli,
    own,
    database: join(data, 'probe.sqlite'),
    /** What a database of this version has. */
    shape: shapeOf(join(now, 'probe.sqlite')),
    status: async () => (await cli(own, 'status')) as unknown as Status,
    log: () => readFileSync(join(data, 'daemon.log'), 'utf8'),
  };
}

/** The program that a process runs, with what it was told. */
const ranBy = (...which: string[]): string =>
  execFileSync('ps', ['-ww', '-o', 'args=', ...which], { encoding: 'utf8' });

type Place = Awaited<ReturnType<typeof place>>;

/** Opens the app and waits for the chat. What it gives closes the window as a person does. */
async function openOnLinux({ processes, root, home }: Place) {
  const all = Object.values(networkInterfaces()).flat();
  if (all.some((one) => one && !one.internal))
    throw new Error(
      'This starts a real runtime: run it without a network, as e2e/README.md says.',
    );
  checkDriver();
  const env = { PATH: '', HOME: home };
  const { url, display } = await startDriver(processes, root, env);
  const page = await Page.open(url, executable);
  await page.find('option', /^Dona Marmota/);
  return async () => {
    await askToClose(display);
    await until('the app to end', () => !ranBy('-e').includes(executable));
  };
}

/** Opens it without Finder, to give it an empty environment. */
function openOnMac({ processes, root, home }: Place, path = executable) {
  // Nor may it touch the accounts of the person, or the notifications of the app that is theirs: to
  // macOS both apps are the same one.
  const own = ['com.gabrielmalonso.whatscli-desktop', 'whatscli-next']
    .map((name) => join(homedir(), 'Library/Application Support', name))
    .concat(join(homedir(), '.whatscli'))
    .map((path) => `(subpath ${JSON.stringify(path)})`);
  const rules = `(version 1)(allow default)
    (deny network-outbound (remote ip))
    (deny file-read* file-write* ${own.join(' ')})
    (deny mach-lookup (global-name "com.apple.usernotifications.usernotificationservice"))`;
  const { pid } = processes.start(
    '/usr/bin/sandbox-exec',
    ['-p', rules, path],
    {
      PATH: '',
      HOME: home,
      TMPDIR: root,
      WHATSCLI_DESKTOP_SETTINGS: `${root}/accounts.json`,
    },
  );
  // As "Quit" in the Dock, which asks nothing.
  const quit = `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate`;
  return {
    pid,
    quit: () => {
      execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', quit]);
    },
  };
}

/** How wide each window of a process on macOS is. */
function widthsOf(pid: number): number[] {
  const list = `ObjC.import('CoreGraphics');
    const all = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0);
    JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject(all))
      .filter((one) => one.kCGWindowOwnerPID === ${pid})
      .map((one) => one.kCGWindowBounds.Width))`;
  return JSON.parse(
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', list], {
      encoding: 'utf8',
    }),
  );
}

test('the notices of what is inside the app are files that a person can read', () => {
  check(executable, 'run `pnpm app:build && pnpm app:bundle`');
  for (const [name, words] of [
    ['THIRD_PARTY_LICENSES.txt', /baileys[^]+Mozilla Public License/],
    ['NODE_LICENSE.txt', /Node\.js is licensed/],
    ['PDFJS_LICENSE.txt', /pdfjs-dist\/LICENSE[^]+Apache License[^]+OpenJPEG/i],
  ] as const)
    assert.match(readFileSync(join(inside, name), 'utf8'), words);
});

test('the Node.js inside the app loads the native file of calls', () => {
  check(executable, 'run `pnpm app:build && pnpm app:bundle`');
  // In the signed app, macOS loads it only when the same certificate signed both.
  const said = execFileSync(
    join(inside, 'node'),
    [
      ...['--print', 'typeof require(process.argv[1]).PeerConnection'],
      join(inside, 'calls/node_datachannel.node'),
    ],
    { encoding: 'utf8', env: {} },
  );
  assert.equal(said, 'function\n');
});

test('with nothing installed, the app turns on the runtime inside it, talks to it and turns it off', async (context) => {
  const here = await place(context);
  const quit = isMac ? openOnMac(here).quit : await openOnLinux(here);
  const { pid } = await until(
    'the runtime',
    async () => {
      const status = await here.status();
      return status.running && status;
    },
    30_000,
  );
  assert.equal(
    ranBy('-p', String(pid)).split(' --data-dir')[0],
    `${here.own[0]} --optimize-for-size ${join(inside, 'daemon.js')}`,
  );
  assert.match(
    JSON.stringify(await here.cli(here.own, 'chats')),
    /12025550101@s\.whatsapp\.net/,
  );
  // The app wrote down that it is its own.
  await until(
    'the app to know it',
    () =>
      readFileSync(join(here.root, 'runtimes.json'), 'utf8').includes(
        `"pid": ${pid}`,
      ),
    undefined,
    /ENOENT/,
  );
  await quit();
  await until('the runtime to end', async () => !(await here.status()).running);
  assert.match(
    here.log(),
    /"event":"shutdown-complete","reason":"stop-command"/,
  );
  assert.equal(here.log().match(/"event":"startup"/g)?.length, 1);
});

test('an account of an older version opens with its chats, and its database becomes one of this version', async (context) => {
  const here = await place(context, true);
  const missing = () => {
    const has = new Set(shapeOf(here.database));
    return here.shape.filter((one) => !has.has(one));
  };
  assert.notDeepEqual(missing(), []);
  await here.cli(here.own, 'observability', 'enable');
  const quit = isMac ? openOnMac(here).quit : await openOnLinux(here);
  // The app itself asked for the chats, before anything here did.
  await until(
    'the app to read the chats',
    async () => {
      const { data } = await here.cli(
        here.own,
        ...['observability', 'query', '--command', 'chats'],
      );
      return /"action":"chats".*"count":[1-9]/.test(JSON.stringify(data));
    },
    30_000,
  );
  const read = async (...args: string[]) =>
    JSON.stringify(await here.cli(here.own, ...args));
  const chats = await read('chats');
  for (const name of ['Dona Marmota', 'Seu Tatu', 'Clube do Balão'])
    assert.ok(chats.includes(name), name);
  const direct = await read('messages', '--jid', '12025550101@s.whatsapp.net');
  assert.match(
    direct,
    /Bom dia do banco antigo.*Foto do balão|Foto do balão.*Bom dia do banco antigo/,
  );
  assert.match(direct, /👍/);
  const group = await read('messages', '--jid', '120363000000000001@g.us');
  assert.match(group, /Eu vou/);
  assert.match(group, /Quem vem no sábado\?/);
  await quit();
  await until('the runtime to end', async () => !(await here.status()).running);
  assert.match(
    here.log(),
    /"event":"shutdown-complete","reason":"stop-command"/,
  );
  assert.deepEqual(missing(), []);
  const db = new DatabaseSync(here.database, { readOnly: true });
  assert.deepEqual(
    db
      .prepare('PRAGMA integrity_check')
      .all()
      .map(({ integrity_check }) => integrity_check),
    ['ok'],
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get()?.n, 6);
  db.close();
});

test(
  'a runtime that another installation turned on is used, and stays on',
  { skip: isMac && 'only the window says that the app uses it' },
  async (context) => {
    const here = await place(context);
    const other: [string, string] = [
      process.execPath,
      join(repository, 'dist/src/cli.js'),
    ];
    const { pid } = await here.cli(other, 'start', '--offline');
    const quit = await openOnLinux(here);
    await quit();
    const status = await here.status();
    assert.deepEqual([status.running, status.pid], [true, pid]);
    assert.equal(here.log().match(/"event":"startup"/g)?.length, 1);
    await here.cli(other, 'stop');
  },
);

test(
  'opened from a disk image, the app only says to move it, and turns nothing on',
  {
    skip:
      (!isMac && 'only macOS opens an app from there') ||
      (given && 'it takes the keyboard from who uses the Mac'),
  },
  async (context) => {
    const here = await place(context);
    const content = join(here.root, 'content');
    const image = join(here.root, 'image.dmg');
    const volume = join(here.root, 'volume');
    cpSync(join(app, '..'), join(content, 'WhatsNext.app'), {
      recursive: true,
      verbatimSymlinks: true,
    });
    const make = ['create', '-srcfolder', content, '-format', 'UDRO', image];
    execFileSync('/usr/bin/hdiutil', make);
    execFileSync('/usr/bin/hdiutil', [
      ...['attach', '-readonly', '-nobrowse', '-mountpoint', volume, image],
    ]);
    try {
      const inImage = 'WhatsNext.app/Contents/MacOS/whatscli-desktop';
      const { pid } = openOnMac(here, join(volume, inImage));
      const widths = await until(
        'the notice',
        () => {
          const all = widthsOf(pid);
          return all.length > 0 && all;
        },
        30_000,
      );
      // The window of the app is never narrower than 480.
      assert.ok(Math.max(...widths) < 480, `${widths}`);
      assert.equal(existsSync(join(here.root, 'runtimes.json')), false);
      assert.equal((await here.status()).running, false);
    } finally {
      here.processes.end();
      execFileSync('/usr/bin/hdiutil', ['detach', '-force', volume]);
    }
  },
);
