import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import type { Plugin } from 'rolldown';

/**
 * Joins the built CLI and runtime with their dependencies in a directory that needs only Node.js:
 *
 *   pnpm bundle   builds, and writes bundle/ again
 *
 * `cli.js` starts `daemon.js` by its path, so both keep their names. The JavaScript is that of
 * dist/src, with its stamp: `status` answers the same build fingerprint.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));

/**
 * What the SDK and `ws` ask for and work without. Only sharp is installed here, and it is native;
 * the SDK would use it to measure a photo, which the runtime never leaves to it (`fileContent`).
 */
const leftOut = [
  'audio-decode',
  'better-sqlite3',
  'bufferutil',
  'bun:sqlite',
  'jimp',
  'link-preview-js',
  'sharp',
  'utf-8-validate',
];

/** Published without the license of its repository, which is the one that Baileys brings. */
const licensedBy: Record<string, string> = { 'baileys-core': 'baileys' };

/**
 * How the engine of calls finds its two files that are not JavaScript. In the bundle both are in
 * `calls/`, beside the file that has the engine.
 */
const callFiles: Plugin = {
  name: 'call-files',
  transform(code, id) {
    const found = [
      {
        file: '/baileys-voip/dist/wasm.js',
        text: "new URL('../pkg/baileys_voip_bg.wasm', import.meta.url)",
        here: "new URL('calls/baileys_voip_bg.wasm', import.meta.url)",
      },
      {
        // It hides the name from a bundler, and would look for the package.
        file: '/baileys-voip/dist/relay/node.js',
        text: 'import(packageName)',
        here: "import('node-datachannel')",
      },
      {
        file: '/node-datachannel/dist/esm/lib/node-datachannel.mjs',
        text: 'const nodeDataChannel = loadBinding();',
        here: "const nodeDataChannel = require('./calls/node_datachannel.node');",
      },
    ].find(({ file }) => id.endsWith(file));
    if (!found) return null;
    if (code.split(found.text).length !== 2)
      throw new Error(`${found.file} changed: see how it finds its files now`);
    return code.replace(found.text, found.here);
  },
};

/** The native file of `node-datachannel` that this system loads, of the several there are. */
async function nativeFile(): Promise<string> {
  await import('node-datachannel');
  const loaded = Object.keys(createRequire(import.meta.url).cache);
  const file = loaded.find((path) => path.endsWith('/node_datachannel.node'));
  if (!file) throw new Error('node-datachannel loaded no native file');
  return file;
}

type Package = { directory: string; name: string; version: string };

const manifest = (directory: string) =>
  JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
    name?: string;
    version?: string;
    license?: string;
  };

/** The package that a file belongs to. A package.json without a name only marks a module format. */
function packageOf(file: string): Package {
  for (
    let directory = dirname(file);
    directory !== dirname(directory);
    directory = dirname(directory)
  )
    try {
      const { name, version } = manifest(directory);
      if (name && version) return { directory, name, version };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  throw new Error(`No package has ${file}`);
}

/** The license of each package, and every other notice it brings, in full. */
export function licenseNotices(packages: readonly Package[]): string {
  const files = ({ directory }: Package, pattern: RegExp) =>
    readdirSync(directory)
      .filter((name) => pattern.test(name))
      .sort()
      .map((name) => readFileSync(join(directory, name), 'utf8').trim());
  return packages
    .map((it) => {
      const lender = packages.find(({ name }) => name === licensedBy[it.name]);
      const own = files(it, /^(licen[cs]e|copying)/i);
      const texts = own.length || !lender ? own : files(lender, /^licen[cs]e/i);
      const { license } = manifest(it.directory);
      if (!license || !texts.some(Boolean))
        throw new Error(`${it.name} ${it.version} has no license`);
      return [
        `${'='.repeat(80)}\n${it.name} ${it.version} (${license})\n${'='.repeat(80)}`,
        ...texts,
        ...files(it, /^(notice|third[-_]party)/i),
      ].join('\n\n');
    })
    .join('\n\n')
    .concat('\n');
}

/** The notices, kept in `scripts/`, of what is compiled into a package: those of its version. */
export function insideOf(
  name: string,
  file: string,
  packages: readonly Pick<Package, 'name' | 'version'>[],
): string {
  const notices = readFileSync(join(root, 'scripts', file), 'utf8');
  const version = packages.find((it) => it.name === name)?.version;
  const [title] = notices.split('\n');
  if (!version || !title?.endsWith(` inside ${name} ${version}`))
    throw new Error(`scripts/${file} is not of ${name} ${version}`);
  return notices;
}

/** The crates that a WebAssembly file names in its own paths and the notices do not. */
export function unlicensedCrates(wasm: Buffer, notices: string): string[] {
  const paths = /\/([\w-]+)-\d+\.\d+\.\d+[^/\s]*\/src\//g;
  const names = [...wasm.toString('latin1').matchAll(paths)].map(
    ([, name]) => name!,
  );
  return [...new Set(names)].filter(
    (name) => !new RegExp(`(^|\\s)${name} \\d`, 'm').test(notices),
  );
}

/**
 * The same JavaScript, with each character that is not ASCII written as an escape. V8 keeps the
 * source of what runs, and Node.js gives it two bytes for each character of a file that has only
 * one of them. After a backslash an escape would say something else: such a one stays, and the
 * test finds it.
 */
const ascii = (source: string): string =>
  source.replace(
    /(?<!\\)[^\0-\x7f]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** Writes the bundle in an empty or new directory, and returns the packages in it. */
export async function bundle(directory: string): Promise<Package[]> {
  const build = await rolldown({
    cwd: root,
    input: {
      cli: 'dist/src/cli.js',
      daemon: 'dist/src/daemon.js',
      'call-engine': 'dist/src/call-engine.js',
    },
    platform: 'node',
    external: leftOut,
    // What the groups below ask for.
    preserveEntrySignatures: 'allow-extension',
    plugins: [callFiles],
    onLog: (_level, { message }) => {
      // Such as a new dependency that is not installed: it would fail only when it is used.
      throw new Error(message);
    },
  });
  const { output } = await build.write({
    dir: directory,
    chunkFileNames: '[name].js',
    codeSplitting: {
      includeDependenciesRecursively: false,
      groups: [
        {
          name: 'calls',
          test: /\/(baileys-voip|node-datachannel|detect-libc)\//,
        },
        { name: 'sdk', test: /\/node_modules\//, minShareCount: 2 },
        { name: 'diagnostics', test: /\/dist\/src\//, minShareCount: 2 },
      ],
    },
  });
  await build.close();
  for (const { type, fileName } of output)
    if (type === 'chunk') {
      const file = join(directory, fileName);
      writeFileSync(file, ascii(readFileSync(file, 'utf8')));
    }
  const modules = output.flatMap((file) =>
    file.type === 'chunk' ? file.moduleIds : [],
  );
  const found = new Map<string, Package>();
  for (const id of modules) {
    // The bundler's own helpers have no file.
    const file = id.startsWith('\0rolldown/')
      ? fileURLToPath(import.meta.resolve('rolldown'))
      : id;
    const it = packageOf(file);
    found.set(it.directory, it);
  }
  const packages = [...found.values()].sort((a, b) =>
    `${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1,
  );
  const core = packages.find(({ name }) => name === 'baileys-core');
  if (!core) throw new Error('baileys-core is not in the bundle');
  const engine = packages.find(({ name }) => name === 'baileys-voip');
  if (!engine) throw new Error('baileys-voip is not in the bundle');
  // The SDK reads these beside the file that it is in.
  cpSync(join(core.directory, 'dist/wasm'), join(directory, 'wasm'), {
    recursive: true,
  });
  mkdirSync(join(directory, 'calls'));
  for (const file of [
    join(engine.directory, 'pkg/baileys_voip_bg.wasm'),
    await nativeFile(),
  ])
    copyFileSync(file, join(directory, 'calls', basename(file)));
  const notices = [
    licenseNotices(packages),
    // The SDK lists the crates it asked for, but not what the compiler adds to all of them.
    readFileSync(join(root, 'scripts/rust-library-licenses.txt'), 'utf8'),
    // The packages of calls say nothing of what was compiled into them.
    insideOf('baileys-voip', 'call-engine-licenses.txt', packages),
    insideOf('node-datachannel', 'node-datachannel-licenses.txt', packages),
  ].join('\n');
  for (const name of readdirSync(directory, {
    recursive: true,
    encoding: 'utf8',
  })) {
    if (!name.endsWith('.wasm')) continue;
    const wasm = readFileSync(join(directory, name));
    const missing = unlicensedCrates(wasm, notices);
    if (missing.length)
      throw new Error(`${name} has no license for ${missing.join(', ')}`);
  }
  writeFileSync(join(directory, 'THIRD_PARTY_LICENSES.txt'), notices);
  const { name, version, license } = manifest(root);
  writeFileSync(
    join(directory, 'package.json'),
    `${JSON.stringify({ name, version, license, type: 'module' }, null, 2)}\n`,
  );
  return packages;
}

if (import.meta.main) {
  const directory = join(root, 'bundle');
  rmSync(directory, { recursive: true, force: true });
  const packages = await bundle(directory);
  process.stdout.write(`bundle: ${packages.length} packages\n`);
}
