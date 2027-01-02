/**
 * Makes the disk image that a person downloads, for a Mac with Apple silicon:
 *
 *   pnpm app:dmg           # signed, and notarized by Apple: see docs/disk-image.md
 *   pnpm app:dmg --local   # without Apple, only for the Mac that made it
 *
 * The image is in `target/release/bundle/dmg` only once every check passed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  accessSync,
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { assessApp, assessImage, type Ask } from './gatekeeper.ts';

const root = resolve(import.meta.dirname, '..');
const target = resolve(root, process.env.CARGO_TARGET_DIR ?? 'target');
const bundle = join(target, 'release/bundle');
const design = join(root, 'src-tauri/dmg');
/** On the disk of `bundle`, so that the image goes there at once. */
const work = join(target, 'app-dmg');
/** What the image has in it. */
const content = join(work, 'content');
const app = join(content, 'WhatsNext.app');
const identifier = 'com.gabrielmalonso.whatscli-desktop';

const local = process.argv[2] === '--local';
if (process.argv.length > (local ? 3 : 2))
  throw new Error('Only `--local` is known here.');
const name = local ? 'WhatsNext-local.dmg' : 'WhatsNext.dmg';

/** What the commands say goes with the diagnostics. */
const run = (
  file: string,
  args: string[],
  env?: Record<string, string>,
): void => {
  execFileSync(file, args, {
    cwd: root,
    stdio: ['ignore', 2, 2],
    env: { ...process.env, ...env },
  });
};

/** Anybody can read what is in the app: not where it was made, which has the name of a person. */
function checkPlaces(folder: string): void {
  const places = [homedir(), resolve(root, '../..')];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const bytes = readFileSync(join(entry.parentPath, entry.name));
    if (places.some((place) => bytes.includes(place)))
      throw new Error(`${entry.name} says in which folder it was made.`);
  }
}

type Notary = {
  key: string;
  keyId: string;
  issuer: string;
  /** The hash of it: with its name, an error of `codesign` would say whose it is. */
  certificate: string;
};

/** All that Apple needs, before the minutes that a build takes. */
function readNotary(): Notary {
  const {
    NOTARY_KEY: key = '',
    NOTARY_KEY_ID: keyId = '',
    NOTARY_ISSUER: issuer = '',
  } = process.env;
  if (!key || !keyId || !issuer)
    throw new Error(
      'To notarize, set NOTARY_KEY (the path of the .p8 file), NOTARY_KEY_ID and NOTARY_ISSUER. See docs/disk-image.md.',
    );
  try {
    accessSync(key);
  } catch {
    throw new Error('There is no file that can be read at NOTARY_KEY.');
  }
  const found = execFileSync(
    'security',
    ['find-identity', '-v', '-p', 'codesigning'],
    { encoding: 'utf8' },
  );
  const certificates = Array.from(
    found.matchAll(/([0-9A-F]{40}) "Developer ID Application: /g),
    ([, hash]) => hash!,
  );
  if (certificates.length !== 1)
    throw new Error(
      `The keychain must have one valid "Developer ID Application" certificate, and has ${certificates.length}.`,
    );
  return { key, keyId, issuer, certificate: certificates[0]! };
}

/** Asks Apple. No error says the command, which has what identifies the account. */
function askNotary(notary: Notary, ...args: string[]): Record<string, unknown> {
  const { key, keyId, issuer } = notary;
  const { stdout, stderr } = spawnSync(
    'xcrun',
    [
      'notarytool',
      ...args,
      ...['--key', key, '--key-id', keyId, '--issuer', issuer],
      ...['--output-format', 'json'],
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  try {
    return JSON.parse(stdout);
  } catch {
    const said = [key, keyId, issuer].reduce(
      (text, secret) => text.replaceAll(secret, '…'),
      `${stdout}${stderr}`,
    );
    throw new Error(`notarytool did not answer: ${said.trim()}`);
  }
}

/** Apple looks at the file, and its answer is put in `stapled`, to be read without a network. */
function notarize(notary: Notary, file: string, stapled: string): void {
  process.stderr.write('Waiting for Apple to notarize. It can take minutes.\n');
  const { id, status } = askNotary(
    notary,
    ...['submit', file, '--wait', '--timeout', '30m'],
  );
  if (typeof id !== 'string') throw new Error('Apple took no file.');
  // Still in progress, it has no log.
  const { issues } =
    status === 'In Progress'
      ? { issues: 'Apple did not end in 30 minutes.' }
      : askNotary(notary, 'log', id);
  if (issues) process.stderr.write(`${JSON.stringify(issues, null, 2)}\n`);
  if (status !== 'Accepted')
    throw new Error(`Apple did not accept the file: ${String(status)}`);
  run('xcrun', ['stapler', 'staple', stapled]);
  run('xcrun', ['stapler', 'validate', stapled]);
}

function sign(path: string, ...options: string[]): void {
  const by = notary ? [notary.certificate, '--timestamp'] : ['-'];
  run('codesign', ['--force', '--sign', ...by, ...options, path]);
}
const hardened = ['--options', 'runtime'];

if (process.platform !== 'darwin' || process.arch !== 'arm64')
  throw new Error('Only a Mac with Apple silicon makes the disk image.');
const made = join(bundle, 'dmg', name);
rmSync(made, { force: true });
const notary = local ? undefined : readNotary();
// Rust writes the path of each library in what it makes.
run('pnpm', ['app:build'], {
  CARGO_ENCODED_RUSTFLAGS: `--remap-path-prefix=${homedir()}=/build`,
});
run('pnpm', ['app:bundle']);

rmSync(work, { recursive: true, force: true });
mkdirSync(content, { recursive: true });
run('ditto', [join(bundle, 'macos/WhatsNext.app'), app]);
checkPlaces(app);
// From the inside out: the signature of the app covers the others.
const runtime = join(app, 'Contents/Resources/runtime');
const node = join(runtime, 'node');
const calls = join(runtime, 'calls/node_datachannel.node');
// The hardened Node.js loads only what the same certificate signed, and this came with no maker.
sign(calls, '--identifier', `${identifier}.calls`);
// The signature that came with it lets any program debug it, which Apple refuses to notarize.
sign(
  node,
  // Without a certificate there is no maker to compare, and the hardened one would load nothing.
  ...(notary ? hardened : []),
  ...['--identifier', `${identifier}.node`],
  ...['--entitlements', join(design, 'Node.entitlements')],
);
sign(app, ...hardened, ...['--entitlements', join(design, 'App.entitlements')]);
// Apple notarizes it also when macOS would refuse to load it.
run(node, ['--eval', 'require(process.argv[1])', calls]);
run('codesign', ['--verify', '--deep', '--strict', app]);
if (notary) {
  // The app has Apple's answer in it too: it leaves the image, and can open without a network.
  const zip = join(work, 'WhatsNext.zip');
  run('ditto', ['-c', '-k', '--keepParent', app, zip]);
  notarize(notary, zip, app);
}

symlinkSync('/Applications', join(content, 'Aplicativos'));
cpSync(join(design, 'background.png'), join(content, '.background.png'));
cpSync(join(design, 'DS_Store'), join(content, '.DS_Store'));
const image = join(work, 'unchecked.dmg');
run('hdiutil', [
  'create',
  ...['-volname', 'WhatsNext', '-srcfolder', content],
  ...['-fs', 'HFS+', '-format', 'ULMO', image],
]);
if (notary) {
  sign(image, ...hardened, '--identifier', `${identifier}.dmg`);
  notarize(notary, image, image);
  const ask: Ask = (file, args) => spawnSync(file, args, { encoding: 'utf8' });
  assessApp(ask, app);
  assessImage(ask, image);
}
mkdirSync(join(bundle, 'dmg'), { recursive: true });
renameSync(image, made);
process.stdout.write(
  `${made}\n${(statSync(made).size / 1e6).toFixed(1)} MB${local ? ', only for this Mac: Apple did not see it' : ''}\n`,
);
