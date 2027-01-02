import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

/**
 * Writes the notices of the Rust crates inside the WebAssembly of `baileys-voip`, which does not
 * bring them. Needed only when its version changes, and it needs Cargo and the network:
 *
 *   git clone --depth 1 --branch baileys-voip@VERSION https://github.com/WhiskeySockets/Baileys DIR
 *   node scripts/call-engine-licenses.ts DIR/packages/voip
 */
const output = join(import.meta.dirname, 'call-engine-licenses.txt');

type Crate = {
  name: string;
  version: string;
  license: string;
  manifest_path: string;
  source: string | null;
};
type Metadata = { packages: Crate[] };

const source = resolve(process.argv[2] ?? '.');
const rust = join(source, 'rust');
const { name: engine, version } = JSON.parse(
  readFileSync(join(source, 'package.json'), 'utf8'),
) as { name: string; version: string };
if (engine !== 'baileys-voip')
  throw new Error(
    `The folder of baileys-voip is wanted, not that of ${engine}`,
  );

const cargo = (...args: string[]): string =>
  execFileSync('cargo', [...args, '--locked'], {
    cwd: rust,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
const target = 'wasm32-unknown-unknown';
/** What is compiled in, without what only helps to compile. */
const compiled = new Set(
  cargo(
    ...['tree', '--target', target, '--edges', 'normal,no-proc-macro'],
    ...['--prefix', 'none', '--format', '{p}'],
  )
    .split('\n')
    .map((line) => line.split(' ').slice(0, 2).join(' ')),
);
const { packages } = JSON.parse(
  cargo('metadata', '--format-version', '1', '--filter-platform', target),
) as Metadata;
const crates = packages.filter(
  ({ name, version, source }) => source && compiled.has(`${name} v${version}`),
);

/** The last one is of a notice that `waproto` refers to. */
const isNotice = /^(licen[cs]e|copying|unlicense|notice|buffa-apache)/i;
const textOf = (path: string): string => readFileSync(path, 'utf8').trim();

/** The notices of a crate: of those that it lets choose from, MIT. */
function noticesOf({ name, license, manifest_path, source }: Crate): string[] {
  const directory = dirname(manifest_path);
  // At the root of a repository there are other crates too.
  const others = globSync('*/**/Cargo.toml', { cwd: directory })
    .map(dirname)
    .concat('tests');
  const files = globSync('**/*', { cwd: directory, withFileTypes: true })
    .filter((entry) => entry.isFile() && isNotice.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => {
      const inside = relative(directory, path);
      return !others.some((other) => inside.startsWith(`${other}/`));
    })
    .sort();
  // A crate of a repository with several has its license at the root.
  if (source?.startsWith('git+') && !files.includes(join(directory, 'LICENSE')))
    for (let above = dirname(directory); ; above = dirname(above)) {
      const [root] = globSync('LICENSE', { cwd: above });
      if (root) {
        files.unshift(join(above, root));
        break;
      }
      if (above === dirname(above)) throw new Error(`${name} has no license`);
    }
  const mit = files.find((path) => /^license-mit/i.test(basename(path)));
  if (mit && /MIT/.test(license) && !/ AND /.test(license))
    return [textOf(mit)];
  if (files.length) return files.map(textOf);
  // Libcrux says only which one it is, and this license is the same text for everybody.
  const apache = packages.find(({ name }) => name === 'zeroize');
  if (license === 'Apache-2.0' && apache)
    return [textOf(join(dirname(apache.manifest_path), 'LICENSE-APACHE'))];
  throw new Error(`${name} has no license`);
}

const byText = new Map<string, string[]>();
for (const crate of crates)
  for (const text of noticesOf(crate))
    byText.set(text, [
      ...(byText.get(text) ?? []),
      `${crate.name} ${crate.version}`,
    ]);
writeFileSync(
  output,
  [
    `# The Rust crates inside baileys-voip ${version}`,
    'Written by `scripts/call-engine-licenses.ts`. Where a crate lets one choose, its MIT license.',
    ...[...byText]
      .map(([text, names]) => `## ${names.sort().join(', ')}\n\n${text}`)
      .sort(),
  ].join('\n\n') + '\n',
);
process.stdout.write(`${crates.length} crates, ${byText.size} notices\n`);
