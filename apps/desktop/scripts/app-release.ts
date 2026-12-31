/**
 * Publishes a version of the app, from the owner's Mac: see docs/releasing.md.
 *
 *   pnpm app:release --notes FILE      # makes it, tests it, and gives it to who tests
 *   pnpm app:release --promote 0.2.0   # gives the same files to everyone
 *
 * With `--rehearse`, either one does all that it can and writes nothing on GitHub. The first problem
 * stops it, and until its last step it leaves at most a draft, which only the owner sees.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assessApp, assessImage, type Ask } from './gatekeeper.ts';
import {
  checkManifest,
  checkSignature,
  packed,
  writeManifest,
} from './update-files.ts';

const root = resolve(import.meta.dirname, '..');
const repository = 'gabrielMalonso/whatscli-next';
const image = 'WhatsNext.dmg';
const sums = 'SHA256SUMS';

export type Tools = {
  ask: Ask;
  /** For what takes minutes: what it says goes with the diagnostics as it comes. */
  show: (file: string, args: string[], env?: Record<string, string>) => void;
  say: (text: string) => void;
};
type Common = {
  tools: Tools;
  target: string;
  rehearse: boolean;
  /** The half of the key of the updates that is in the app. */
  publicKey: string;
};
/** The path of the other half, which no version goes out without, and its password. */
type PrivateKey = { path: string; password: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean };

const tagOf = (version: string): string => `app-v${version}`;
const filesOf = (version: string): string =>
  `https://github.com/${repository}/releases/download/${tagOf(version)}`;

/** Only numbers, as macOS asks for. Whether it is a test is said by its release, not by its name. */
function numbersOf(version: string): number[] {
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version))
    throw new Error(`A version is three numbers, as 0.2.0: ${version}`);
  return version.split('.').map(Number);
}

function isNewer(version: string, than: string): boolean {
  const other = numbersOf(than);
  const difference = numbersOf(version)
    .map((number, at) => number - other[at]!)
    .find((one) => one !== 0);
  return difference !== undefined && difference > 0;
}

/** The only place with the number of the version. The rest takes it from there. */
export function readVersion(manifest: string): string {
  const [, version] = /^version = "([^"]+)"$/m.exec(manifest) ?? [];
  if (!version) throw new Error('Cargo.toml has no version.');
  return version;
}

const gh = ({ ask }: Tools, ...args: string[]): string =>
  ask('gh', args).stdout.trim();
const linesOf = (text: string): string[] => text.split('\n').filter(Boolean);

function readReleases(tools: Tools): Release[] {
  const path = `repos/${repository}`;
  if (gh(tools, 'api', path, '--jq', '.permissions.push') !== 'true')
    throw new Error(`This account of \`gh\` cannot publish in ${repository}.`);
  const releases = linesOf(
    gh(
      tools,
      ...['api', '--paginate', `${path}/releases?per_page=100`],
      ...['--jq', '.[] | {tag_name, draft, prerelease} | tojson'],
    ),
  ).map((line) => JSON.parse(line) as Release);
  // GitHub could call it the latest one, which is what a person downloads.
  const foreign = releases.find(
    ({ tag_name, draft, prerelease }) =>
      !draft && !prerelease && !tag_name.startsWith('app-v'),
  );
  if (foreign)
    throw new Error(
      `${foreign.tag_name} is not a version of the app: make it a pre-release first.`,
    );
  return releases;
}

const versionsOf = (tags: string[]): string[] =>
  tags
    .filter((tag) => tag.startsWith('app-v'))
    .map((tag) => tag.slice('app-v'.length));

function mustBeNewer(version: string, others: string[]): void {
  const last = others.find((other) => !isNewer(version, other));
  if (last)
    throw new Error(`${version} is not newer than ${last}, which is out.`);
}

const howToRemove = (tag: string): string =>
  `Look at it, and remove it with: gh release delete ${tag} --repo ${repository} --yes`;

/** The commit that is checked out, with nothing changed. */
function cleanCommit({ ask }: Tools): string {
  if (ask('git', ['status', '--porcelain']).stdout.trim())
    throw new Error('There are files that are not in the commit.');
  return ask('git', ['rev-parse', 'HEAD']).stdout.trim();
}

/** What must be true before the minutes that a build takes. */
function checkStart(
  { tools, rehearse }: Common,
  version: string,
): { commit: string } {
  numbersOf(version);
  const commit = cleanCommit(tools);
  const releases = readReleases(tools);
  const draft = releases.find(
    ({ tag_name, draft }) => draft && tag_name.startsWith('app-v'),
  );
  if (draft)
    throw new Error(
      `${draft.tag_name} is a draft that did not go out. ${howToRemove(draft.tag_name)}`,
    );
  // A tag stays when its release is deleted, and the number was used.
  const tags = linesOf(
    gh(
      tools,
      ...['api', `repos/${repository}/git/matching-refs/tags/app-v`],
      ...['--jq', '.[].ref | ltrimstr("refs/tags/")'],
    ),
  );
  mustBeNewer(
    version,
    versionsOf([...tags, ...releases.map(({ tag_name }) => tag_name)]),
  );

  /** A rehearsal goes on, to try a change before it is in `main`. */
  const only = (problem: string): void => {
    if (!rehearse) throw new Error(problem);
    tools.say(`Not in a rehearsal: ${problem}`);
  };
  let place = 'unknown to GitHub';
  try {
    place = gh(
      tools,
      ...['api', `repos/${repository}/compare/main...${commit}`],
      ...['--jq', '.status'],
    );
  } catch (error) {
    if (!String(error).includes('404')) throw error;
  }
  if (place !== 'identical' && place !== 'behind')
    only(`The commit ${commit} is not in main (${place}).`);
  else {
    const checks = linesOf(
      gh(
        tools,
        ...['api', '--paginate', '--method', 'GET'],
        `repos/${repository}/commits/${commit}/check-runs`,
        ...['-f', 'check_name=All checks', '-f', 'filter=latest'],
        ...['--jq', '.check_runs[] | .conclusion // .status'],
      ),
    );
    if (!checks.length || checks.some((result) => result !== 'success'))
      only(
        `"All checks" did not pass on ${commit}: ${checks.join(', ') || 'it never ran'}.`,
      );
  }
  return { commit };
}

const hashOf = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

/** An empty folder of this command. */
function emptyFolder(...path: string[]): string {
  const folder = join(...path);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** What a Mac asks of the image and of the app in it, which this takes out as a person does. */
function openImage(
  { ask }: Tools,
  target: string,
  file: string,
  version: string,
): string {
  ask('xcrun', ['stapler', 'validate', file]);
  assessImage(ask, file);
  const folder = emptyFolder(target, 'app-release/opened');
  // Not in `target`: macOS mounts nothing inside an external disk.
  const volume = mkdtempSync(join(tmpdir(), 'app-release-'));
  const app = join(folder, 'WhatsNext.app');
  try {
    ask('hdiutil', [
      ...['attach', '-readonly', '-nobrowse', '-mountpoint', volume, file],
    ]);
    try {
      ask('ditto', [join(volume, 'WhatsNext.app'), app]);
    } finally {
      ask('hdiutil', ['detach', '-force', volume]);
    }
  } finally {
    rmdirSync(volume);
  }
  checkApp(ask, app, version);
  return app;
}

/** What a Mac asks of the app itself, wherever it came out of. */
function checkApp(ask: Ask, app: string, version: string): void {
  ask('codesign', ['--verify', '--deep', '--strict', app]);
  ask('xcrun', ['stapler', 'validate', app]);
  assessApp(ask, app);
  const inside = ask('plutil', [
    ...['-extract', 'CFBundleShortVersionString', 'raw'],
    join(app, 'Contents/Info.plist'),
  ]).stdout.trim();
  if (inside !== version)
    throw new Error(`The app says that it is ${inside}, and not ${version}.`);
}

/** Exactly the files of the list, each with the SHA-256 that it had when it was made. */
function checkFiles(folder: string, list: string): void {
  const wanted = new Map(
    linesOf(list).map((line) => {
      const [hash = '', name = ''] = line.split('  ');
      return [name, hash];
    }),
  );
  const here = readdirSync(folder).filter((name) => name !== sums);
  for (const name of new Set([...wanted.keys(), ...here]))
    if (!here.includes(name) || wanted.get(name) !== hashOf(join(folder, name)))
      throw new Error(`${name} is not the file that was made here.`);
}

/** Signs a file as the app expects it, and leaves the signature beside it. */
function sign(
  { tools, publicKey }: Common,
  key: PrivateKey,
  file: string,
  version: string,
): void {
  tools.show(
    'pnpm',
    ['tauri', 'signer', 'sign', '--app-version', version, file],
    {
      TAURI_SIGNING_PRIVATE_KEY_PATH: key.path,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: key.password,
    },
  );
  const signature = readFileSync(`${file}.sig`, 'utf8');
  checkSignature(file, signature, publicKey, version);
}

/** Without this, who has the app would never get another version, and nobody could mend that. */
function checkKey(common: Common, key: PrivateKey, version: string): void {
  if (!common.publicKey)
    throw new Error(
      'src-tauri/updates.pub has no key: make the one of the updates first, as docs/releasing.md says.',
    );
  if (!key.path) throw new Error('Set UPDATE_KEY, the path of its other half.');
  const probe = join(emptyFolder(common.target, 'app-release/key'), 'probe');
  writeFileSync(probe, version);
  sign(common, key, probe, version);
}

/** The app that an older one takes: the same checks as of the one in the image. */
function checkUpdate(common: Common, folder: string, version: string): void {
  const { tools, target, publicKey } = common;
  checkManifest(folder, version, publicKey, filesOf(version));
  const out = emptyFolder(target, 'app-release/unpacked');
  tools.ask('tar', ['-xzf', join(folder, packed), '-C', out]);
  const app = join(out, 'WhatsNext.app');
  checkApp(tools.ask, app, version);
  const program = readFileSync(join(app, 'Contents/MacOS/whatscli-desktop'));
  if (!program.includes(publicKey))
    throw new Error('The app does not have the key of its updates.');
}

function download({ tools, target }: Common, tag: string): string {
  const folder = emptyFolder(target, 'app-release/downloaded');
  gh(
    tools,
    ...['release', 'download', tag, '--repo', repository, '--dir', folder],
  );
  return folder;
}

/** Makes a version, tests it, and publishes it as a pre-release, which only who tests gets. */
export function publish(
  common: Common & { version: string; notes: string; key: PrivateKey },
): void {
  const { tools, target, rehearse, version, notes, key } = common;
  if (!notes.trim()) throw new Error('The notes of the version are empty.');
  const tag = tagOf(version);
  const { commit } = checkStart(common, version);
  checkKey(common, key, version);

  const install = ['install', '--frozen-lockfile', '--ignore-scripts'];
  tools.show('pnpm', ['--dir', '../..', ...install]);
  tools.show('pnpm', install);
  tools.show('pnpm', ['app:dmg']);
  const made = join(target, 'release/bundle/dmg', image);
  const app = openImage(tools, target, made, version);
  tools.show('pnpm', ['e2e:bundle'], { WHATSCLI_APP: app });
  if (cleanCommit(tools) !== commit)
    throw new Error('Another commit was checked out during the build.');

  const upload = emptyFolder(target, 'app-release/upload');
  copyFileSync(made, join(upload, image));
  // As it came out of the image, with Apple's answer in it, and nothing that only macOS adds.
  tools.ask('tar', [
    ...['--no-mac-metadata', '--no-xattrs', '-czf', join(upload, packed)],
    ...['-C', join(app, '..'), 'WhatsNext.app'],
  ]);
  sign(common, key, join(upload, packed), version);
  writeManifest(upload, version, notes, filesOf(version));
  checkUpdate(common, upload, version);
  const list = readdirSync(upload)
    .map((name) => `${hashOf(join(upload, name))}  ${name}\n`)
    .join('');
  writeFileSync(join(upload, sums), list);

  if (rehearse) {
    tools.say(
      `Rehearsed ${tag}, and wrote nothing on GitHub. The files are in ${upload}, and the notes would be:\n${notes}`,
    );
    return;
  }
  const text = join(target, 'app-release/notes.md');
  writeFileSync(text, notes);
  try {
    gh(
      tools,
      ...['release', 'create', tag, '--repo', repository],
      ...readdirSync(upload).map((name) => join(upload, name)),
      ...['--draft', '--prerelease', '--latest=false', '--target', commit],
      ...['--title', `WhatsNext ${version}`, '--notes-file', text],
    );
    const folder = download(common, tag);
    checkFiles(folder, list);
    openImage(tools, target, join(folder, image), version);
    checkUpdate(common, folder, version);
  } catch (cause) {
    throw new Error(
      `Nothing was published, but the draft ${tag} may be on GitHub. ${howToRemove(tag)}`,
      { cause },
    );
  }
  gh(
    tools,
    ...['release', 'edit', tag, '--repo', repository],
    ...['--draft=false', '--prerelease', '--latest=false'],
  );
  const now = gh(
    tools,
    ...['api', `repos/${repository}/commits/${tag}`, '--jq', '.sha'],
  );
  if (now !== commit)
    throw new Error(`${tag} went out, but its tag is on ${now}: look at it.`);
  tools.say(
    `${tag} is out for who tests. After trying it, give it to everyone with: pnpm app:release --promote ${version}`,
  );
}

/** Gives everyone the files that were already out for who tests, without making them again. */
export function promote(common: Common & { version: string }): void {
  const { tools, target, rehearse, version } = common;
  numbersOf(version);
  const tag = tagOf(version);
  const releases = readReleases(tools);
  const release = releases.find(({ tag_name }) => tag_name === tag);
  if (!release || release.draft)
    throw new Error(`${tag} is not out for who tests.`);
  if (!release.prerelease) throw new Error(`${tag} is already for everyone.`);
  mustBeNewer(
    version,
    versionsOf(
      releases
        .filter(({ draft, prerelease }) => !draft && !prerelease)
        .map(({ tag_name }) => tag_name),
    ),
  );
  const folder = download(common, tag);
  checkFiles(folder, readFileSync(join(folder, sums), 'utf8'));
  openImage(tools, target, join(folder, image), version);
  checkUpdate(common, folder, version);
  if (rehearse) {
    tools.say(`${tag} can be given to everyone. Nothing changed on GitHub.`);
    return;
  }
  gh(
    tools,
    ...['release', 'edit', tag, '--repo', repository],
    ...['--prerelease=false', '--latest'],
  );
  const latest = gh(
    tools,
    ...['api', `repos/${repository}/releases/latest`, '--jq', '.tag_name'],
  );
  if (latest !== tag)
    throw new Error(`GitHub says that the latest is ${latest}: look at it.`);
  tools.say(`${tag} is out for everyone.`);
}

/**
 * The key that is in the app. Only a rehearsal takes the one of a test: an app with it, or that asks
 * the server of a test, never goes out.
 */
export function publicKeyOf(
  rehearse: boolean,
  kept: string,
  env: Record<string, string | undefined>,
): string {
  const test = Object.keys(env).find((name) =>
    name.startsWith('WHATSCLI_UPDATE_TEST_'),
  );
  if (test && !rehearse)
    throw new Error(`${test} is only for a test: unset it.`);
  return (env.WHATSCLI_UPDATE_TEST_KEY ?? kept).trim();
}

function main(): void {
  const { values } = parseArgs({
    options: {
      notes: { type: 'string' },
      promote: { type: 'string' },
      rehearse: { type: 'boolean', default: false },
    },
  });
  if ((values.notes === undefined) === (values.promote === undefined))
    throw new Error('Give either `--notes FILE` or `--promote VERSION`.');
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Error('Only a Mac with Apple silicon publishes the app.');
  const start = (
    file: string,
    args: string[],
    options: Parameters<typeof spawnSync>[2],
  ) => {
    const { error, status, stdout, stderr } = spawnSync(file, args, {
      cwd: root,
      ...options,
      encoding: 'utf8',
    });
    if (error) throw error;
    if (status !== 0)
      throw new Error(
        `${file} ${args[0]} failed (${status}). ${stderr ?? ''}`.trim(),
      );
    return { stdout, stderr };
  };
  const tools: Tools = {
    ask: (file, args) =>
      start(file, args, { stdio: ['ignore', 'pipe', 'pipe'] }),
    show: (file, args, env) => {
      start(file, args, {
        stdio: ['ignore', 2, 2],
        env: { ...process.env, ...env },
      });
    },
    say: (text) => process.stdout.write(`${text}\n`),
  };
  const target = resolve(root, process.env.CARGO_TARGET_DIR ?? 'target');
  const { rehearse } = values;
  const kept = readFileSync(join(root, 'src-tauri/updates.pub'), 'utf8');
  const publicKey = publicKeyOf(rehearse, kept, process.env);
  const common = { tools, target, rehearse, publicKey };
  if (values.promote !== undefined)
    promote({ ...common, version: values.promote });
  else
    publish({
      ...common,
      key: {
        path: process.env.UPDATE_KEY ?? '',
        password: process.env.UPDATE_KEY_PASSWORD ?? '',
      },
      version: readVersion(readFileSync(join(root, 'Cargo.toml'), 'utf8')),
      // From where the person is, and pnpm changes the folder.
      notes: readFileSync(
        resolve(process.env.INIT_CWD ?? '.', values.notes!),
        'utf8',
      ),
    });
}

if (import.meta.main) main();
