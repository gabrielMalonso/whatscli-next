/**
 * Puts the runtime and its Node.js inside the app, so that it needs neither on the computer:
 *
 *   pnpm app:build && pnpm app:bundle
 *
 * On macOS it makes `target/release/bundle/macos/WhatsNext.app`, without a signature of
 * Apple. On Linux, `target/release/bundle/linux`, only to test the same thing there. The app finds
 * them in the folder `runtime` of its resources (`embedded` in `src-tauri/src/main.rs`).
 */
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { bringFile } from './pinned-file.ts';

/**
 * The official build, from https://nodejs.org/dist/vVERSION/SHASUMS256.txt.asc, whose signature was
 * checked against the keys in the README of Node.js. For another one, check that of its list too.
 */
const version = '24.24.0';
const builds: Record<string, string> = {
  'darwin-arm64':
    'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  'linux-x64':
    'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
};

const root = resolve(import.meta.dirname, '..');
const repository = resolve(root, '../..');
const release = resolve(
  root,
  process.env.CARGO_TARGET_DIR ?? 'target',
  'release',
);
const executable = join(release, 'whatscli-desktop');
const work = join(root, '.tmp/app-bundle');
const runtime = join(work, 'runtime');

/** What the commands say goes with the diagnostics. */
const run = (file: string, args: string[], cwd: string): void => {
  execFileSync(file, args, { cwd, stdio: ['ignore', 2, 2] });
};

/** The executable and its license, without npm and the headers. */
async function bringNode(): Promise<void> {
  const system = `${process.platform}-${process.arch}`;
  const sha256 = builds[system];
  if (!sha256)
    throw new Error(`Only for ${Object.keys(builds).join(' and ')}: ${system}`);
  const name = `node-v${version}-${system}`;
  const path = join(work, `${name}.tar.gz`);
  const url = `https://nodejs.org/dist/v${version}/${name}.tar.gz`;
  await bringFile({ what: `Node.js ${version}`, url, path, sha256 });
  const files = [`${name}/bin/node`, `${name}/LICENSE`];
  run('tar', ['-xzf', path, '-C', work, ...files], work);
  renameSync(join(work, files[0]!), join(runtime, 'node'));
  renameSync(join(work, files[1]!), join(runtime, 'NODE_LICENSE.txt'));
  rmSync(join(work, name), { recursive: true });
}

function sizeOf(path: string): number {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path)
    .map((name) => sizeOf(join(path, name)))
    .reduce((sum, size) => sum + size, 0);
}

try {
  accessSync(executable);
} catch {
  throw new Error('Run `pnpm app:build` before this.');
}
rmSync(runtime, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
run('pnpm', ['bundle'], repository);
cpSync(join(repository, 'bundle'), runtime, { recursive: true });
await bringNode();
// In the executable too, where nobody can read it.
cpSync(
  join(root, 'dist/assets/pdfjs.LICENSE.txt'),
  join(runtime, 'PDFJS_LICENSE.txt'),
);

/** Every size that macOS asks for. The largest is twice that of the picture that there is. */
function makeIcon(): string {
  const sizes = join(work, 'icon.iconset');
  rmSync(sizes, { recursive: true, force: true });
  mkdirSync(sizes);
  for (const size of [16, 32, 128, 256, 512])
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      const picture = join(root, 'src-tauri/icons/icon.png');
      const out = join(sizes, name);
      run('sips', ['-z', pixels, pixels, picture, '--out', out], work);
    }
  const icon = join(work, 'icon.icns');
  run('iconutil', ['-c', 'icns', sizes, '-o', icon], work);
  return icon;
}

let app: string;
let resources: string;
if (process.platform === 'darwin') {
  // Not as `resources` of tauri.conf.json: a build would copy those beside the plain executable
  // too, and it would then use them.
  const bundle = {
    active: true,
    icon: [makeIcon()],
    macOS: { files: { 'Resources/runtime': runtime } },
  };
  const config = JSON.stringify({ bundle });
  run(
    'pnpm',
    ['tauri', 'bundle', '--bundles', 'app', '--no-sign', '--config', config],
    root,
  );
  app = join(release, 'bundle/macos/WhatsNext.app');
  resources = join(app, 'Contents/Resources');
} else {
  app = join(release, 'bundle/linux');
  resources = join(app, 'lib/WhatsNext');
  rmSync(app, { recursive: true, force: true });
  mkdirSync(join(app, 'bin'), { recursive: true });
  mkdirSync(dirname(resources), { recursive: true });
  cpSync(executable, join(app, 'bin/whatscli-desktop'));
  cpSync(runtime, join(resources, 'runtime'), { recursive: true });
}
const inside = join(resources, 'runtime');
const [all, both, node] = [app, inside, join(inside, 'node')].map(sizeOf);
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
process.stdout.write(
  `${app}\n${megabytes(all!)}: Node.js ${megabytes(node!)}, runtime ${megabytes(both! - node!)}, app ${megabytes(all! - both!)}\n`,
);
