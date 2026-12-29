import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

/**
 * Checks that no compiler or linter makes: node scripts/health.ts CHECK...
 *
 *   docs      cited tests and relative links in the documentation exist, and the source map is whole
 *   imports   module boundaries hold and there are no import cycles
 *   lines     source files stay under their size limit
 *   tokens    help and compact responses stay under their token limit (after `pnpm build`)
 *   contract  the desktop app's copy of the CLI response shapes is current (after building apps/tui)
 *
 * `--lower` writes smaller line and token limits. Raising one is an edit of scripts/limits.json,
 * so a reviewer sees it.
 */
const read = (path: string) => readFileSync(path, 'utf8');
const parse = (path: string, text = read(path)) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

/** A test name: fixed text, and `null` where the source interpolates a value. */
export type Name = (string | null)[];

const plain = (text: string) =>
  text.replaceAll('’', "'").replaceAll(/\s+/g, ' ');

export function testNames(path: string, text?: string): Name[] {
  const names: Name[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name
        : node.expression;
      const [name] = node.arguments;
      if (name && ts.isIdentifier(callee) && callee.text === 'test') {
        if (ts.isStringLiteralLike(name)) names.push([plain(name.text)]);
        else if (ts.isTemplateExpression(name))
          names.push([
            plain(name.head.text),
            ...name.templateSpans.flatMap((span) => [
              null,
              plain(span.literal.text),
            ]),
          ]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(path, text));
  return names;
}

/** Whether two patterns can name the same text; `null` stands for any text. */
function overlap(a: Name, b: Name): boolean {
  const letters = (name: Name) =>
    name.flatMap((part) => (part === null ? [null] : [...part]));
  const [left, right] = [letters(a), letters(b)];
  // Row by row: which prefixes of `right` match the prefix of `left` read so far.
  let row = [true];
  for (const letter of right) row.push(letter === null && row.at(-1)!);
  for (const letter of left) {
    const next = [letter === null && row[0]!];
    right.forEach((other, i) => {
      next.push(
        letter === null || other === null
          ? row[i + 1]! || next[i]! || row[i]!
          : letter === other && row[i]!,
      );
    });
    row = next;
  }
  return row.at(-1)!;
}

const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a citation names this test. `…` in the citation stands for any text. An interpolated
 * value must appear somewhere in the test sources, so a removed table row is noticed.
 */
export function cites(citation: string, name: Name, sources: string): boolean {
  const cited = plain(citation);
  if (cited.includes('…'))
    return overlap(
      cited.split('…').flatMap((part, i) => (i ? [null, part] : [part])),
      name,
    );
  const pattern = name
    .map((part) => (part === null ? '(.*?)' : escape(part)))
    .join('');
  const match = new RegExp(`^${pattern}$`).exec(cited);
  return match !== null && match.slice(1).every((v) => sources.includes(v));
}

/** GitHub's anchor for a heading. */
const anchor = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}_\- ]/gu, '')
    .replaceAll(' ', '-');

export function brokenLinks(path: string, text = read(path)): string[] {
  const problems: string[] = [];
  for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!link || /^[a-z]+:/i.test(link)) continue;
    const [file, fragment] = link.split('#') as [string, string?];
    const target = file ? normalize(join(dirname(path), file)) : path;
    if (!existsSync(target)) {
      problems.push(`${path}: ${link} does not exist`);
    } else if (fragment && target.endsWith('.md')) {
      const content = target === path ? text : read(target);
      const anchors = [...content.matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
        anchor(heading!),
      );
      if (!anchors.includes(fragment))
        problems.push(`${path}: ${link} has no such heading`);
    }
  }
  return problems;
}

const sourceMap = 'docs/internals/overview.md';

/** The modules that the source map does not link to. */
export function unmapped(modules: readonly string[], map: string): string[] {
  return modules
    .filter((path) => !map.includes(`](../../${path})`))
    .map(
      (path) =>
        `${sourceMap}: ${path} is not in the source map. Add it to the list of its area`,
    );
}

function docs(): string[] {
  const files = globSync(['test/*.test.ts', 'apps/tui/test/*.test.ts']);
  const tests = new Map(
    files.map((path) => [basename(path, '.test.ts'), testNames(path)]),
  );
  const sources = globSync(['test/**/*.ts', 'apps/tui/test/**/*.ts'])
    .map(read)
    .join('\n');
  const path = 'docs/decisions.md';
  const problems: string[] = [];
  for (const [, file, name] of read(path).matchAll(/`([\w-]+)` › "([^"]+)"/g)) {
    const names = tests.get(file!);
    if (!names?.some((candidate) => cites(name!, candidate, sources)))
      problems.push(
        `${path}: no test "${name}" in ${file}. Update the citation if the test was renamed; if the test was removed, the decision lost its protection.`,
      );
  }
  for (const page of globSync(['*.md', 'docs/**/*.md', 'apps/*/*.md']))
    problems.push(...brokenLinks(page));
  problems.push(...unmapped(globSync('src/**/*.ts'), read(sourceMap)));
  return problems;
}

export type Import = { target: string; dynamic: boolean };
/** Every source file, with what it imports when it runs. Type-only imports do not count. */
export type Graph = Map<string, Import[]>;

export function runtimeImports(path: string, text?: string): Import[] {
  const found: Import[] = [];
  const add = (specifier: ts.Expression | undefined, dynamic: boolean) => {
    if (specifier && ts.isStringLiteralLike(specifier))
      found.push({ target: specifier.text, dynamic });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly) add(node.moduleSpecifier, false);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier, false);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      add(node.arguments[0], true);
    ts.forEachChild(node, visit);
  };
  visit(parse(path, text));
  return found;
}

function graphOf(files: string[]): Graph {
  return new Map(
    files.map((path) => [
      path,
      runtimeImports(path).map(({ target, dynamic }) => {
        if (!target.startsWith('.')) return { target, dynamic };
        const local = normalize(join(dirname(path), target));
        const stem = local.replace(/\.jsx?$/, '');
        return {
          target:
            [local, `${stem}.ts`, `${stem}.tsx`].find((file) =>
              files.includes(file),
            ) ?? local,
          dynamic,
        };
      }),
    ]),
  );
}

/** The shortest import path from a file to a forbidden module, or undefined. */
export function reaches(
  graph: Graph,
  from: string,
  forbidden: readonly string[],
  followDynamic: boolean,
): string[] | undefined {
  const queue = [[from]];
  const seen = new Set([from]);
  for (let path = queue.shift(); path; path = queue.shift())
    for (const { target, dynamic } of graph.get(path.at(-1)!) ?? []) {
      if ((dynamic && !followDynamic) || seen.has(target)) continue;
      seen.add(target);
      if (forbidden.some((m) => target === m || target.startsWith(`${m}/`)))
        return [...path, target];
      queue.push([...path, target]);
    }
  return undefined;
}

/** Groups of files that import each other when they load. */
export function cycles(graph: Graph): string[][] {
  const reach = new Map<string, Set<string>>();
  for (const start of graph.keys()) {
    const seen = new Set<string>();
    const stack = [start];
    for (let file = stack.pop(); file !== undefined; file = stack.pop())
      for (const { target, dynamic } of graph.get(file) ?? [])
        if (!dynamic && !seen.has(target)) {
          seen.add(target);
          stack.push(target);
        }
    reach.set(start, seen);
  }
  const groups = new Map<string, string[]>();
  for (const [file, seen] of reach) {
    if (!seen.has(file)) continue;
    const group = [...seen].filter((other) => reach.get(other)?.has(file));
    groups.set(group.sort().join(), group);
  }
  return [...groups.values()];
}

const storage = ['node:sqlite', 'src/store.ts', 'src/runtime.ts'];
const sqliteOwners = ['src/backup.ts', 'src/store.ts', 'src/store-schema.ts'];

function imports(): string[] {
  const files = globSync([
    'src/**/*.ts',
    'apps/tui/src/**/*.ts',
    'apps/desktop/src/**/*.{ts,tsx}',
  ]);
  const graph = graphOf(files);
  const problems = cycles(graph).map(
    (group) => `import cycle: ${group.join(', ')}`,
  );
  const forbid = (
    from: string,
    modules: string[],
    followDynamic: boolean,
    why: string,
  ) => {
    const path = reaches(graph, from, modules, followDynamic);
    if (path) problems.push(`${path.join(' > ')}: ${why}`);
  };
  forbid(
    'src/cli.ts',
    [...storage, 'baileys'],
    false,
    'each CLI call starts without Baileys, SQLite or the runtime (docs/internals/overview.md)',
  );
  for (const file of files) {
    if (file.startsWith('apps/tui/'))
      forbid(
        file,
        [...storage, 'baileys', 'src/daemon.ts'],
        true,
        'the terminal interface is a client of the runtime (apps/tui/AGENTS.md)',
      );
    for (const { target } of graph.get(file)!) {
      if (target === 'node:sqlite' && !sqliteOwners.includes(file))
        problems.push(
          `${file}: only ${sqliteOwners.join(', ')} open the database`,
        );
      if (
        file.startsWith('apps/desktop/') &&
        /^(src|apps|test)\//.test(target) &&
        !target.startsWith('apps/desktop/')
      )
        problems.push(
          `${file} > ${target}: the desktop app shares no code with the CLI`,
        );
    }
  }
  return problems;
}

type Limits = {
  /** Largest size of a file not listed in `lines`. */
  newFileLines: number;
  lines: Record<string, number>;
  tokens: Record<string, number>;
};
const limitsPath = 'scripts/limits.json';

/** Compares measured values with their limits; `lower` returns the limits that can shrink. */
export function compare(
  measured: Record<string, number>,
  limits: Record<string, number>,
  unit: string,
  fallback?: number,
): { problems: string[]; lower: Record<string, number> } {
  const problems: string[] = [];
  const lower: Record<string, number> = {};
  for (const [name, value] of Object.entries(measured)) {
    const limit = limits[name] ?? fallback;
    if (limit === undefined)
      problems.push(`${name}: ${value} ${unit}, without a limit; add one`);
    else if (value > limit)
      problems.push(`${name}: ${value} ${unit}, over its limit of ${limit}`);
    else if (name in limits) lower[name] = value;
  }
  for (const name of Object.keys(limits))
    if (!(name in measured))
      problems.push(`${name}: has a limit but no longer exists`);
  return { problems, lower };
}

const limits = () => JSON.parse(read(limitsPath)) as Limits;
const save = (value: Limits) =>
  writeFileSync(limitsPath, `${JSON.stringify(value, null, 2)}\n`);

function lines(lowerLimits: boolean): string[] {
  const current = limits();
  const measured = Object.fromEntries(
    globSync([
      'src/**/*.ts',
      'scripts/**/*.ts',
      'apps/tui/src/**/*.ts',
      'apps/desktop/src/**/*.{ts,tsx,css}',
      'apps/desktop/{crates,src-tauri}/**/src/**/*.rs',
    ])
      .filter((path) => !path.includes('.test.'))
      .sort()
      .map((path) => [path, read(path).split('\n').length - 1]),
  );
  const listed = compare(
    Object.fromEntries(
      Object.entries(measured).filter(
        ([path, value]) =>
          path in current.lines || value > current.newFileLines,
      ),
    ),
    current.lines,
    'lines',
    current.newFileLines,
  );
  if (lowerLimits) {
    // In steps of 100, so that two branches rarely touch the same limit.
    current.lines = Object.fromEntries(
      Object.entries(current.lines).flatMap(([path, limit]) => {
        const value = listed.lower[path];
        if (value === undefined) return path in measured ? [[path, limit]] : [];
        const next = Math.min(limit, Math.ceil(value / 100) * 100);
        return next > current.newFileLines ? [[path, next]] : [];
      }),
    );
    save(current);
  }
  return listed.problems.map(
    (problem) => `${problem}. Move a part with its own subject to another file`,
  );
}

function tokens(lowerLimits: boolean): string[] {
  const report = JSON.parse(
    execFileSync(process.execPath, ['dist/scripts/benchmark-output.js'], {
      encoding: 'utf8',
    }),
  ) as {
    help: { tokens: number };
    scenarios: { scenario: string; compact: { tokens: number } }[];
    triage: { enriched: { tokens: number } };
  };
  const current = limits();
  const { problems, lower } = compare(
    {
      help: report.help.tokens,
      triage: report.triage.enriched.tokens,
      ...Object.fromEntries(
        report.scenarios.map((item) => [item.scenario, item.compact.tokens]),
      ),
    },
    current.tokens,
    'tokens',
  );
  if (lowerLimits) {
    current.tokens = { ...current.tokens, ...lower };
    save(current);
  }
  return problems.map(
    (problem) =>
      `${problem}. Agents pay for this text in every call; shorten it, or raise ${limitsPath} and say why in the PR`,
  );
}

const shapesPath = 'crates/fictional-server/tests/cli-shapes.json';

function contract(): string[] {
  // The generator writes next to itself, so a copy leaves this checkout alone.
  const copy = mkdtempSync(join(realpathSync(tmpdir()), 'cli-shapes-'));
  try {
    mkdirSync(join(copy, dirname(shapesPath)), { recursive: true });
    mkdirSync(join(copy, 'scripts'));
    const script = join(copy, 'scripts/cli-shapes.mjs');
    cpSync('apps/desktop/scripts/cli-shapes.mjs', script);
    execFileSync(process.execPath, [script, resolve('.')], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const commands = (path: string) =>
      (JSON.parse(read(path)) as { commands: unknown }).commands;
    return differences(
      commands(join('apps/desktop', shapesPath)),
      commands(join(copy, shapesPath)),
    ).map(
      (path) =>
        `${path}: the CLI's response changed and the desktop app's copy did not. Run \`node scripts/cli-shapes.mjs\` in apps/desktop and update the fictional server`,
    );
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

export function differences(a: unknown, b: unknown, path = ''): string[] {
  if (a === b) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return [path || 'root'];
  const [left, right] = [a, b] as Record<string, unknown>[];
  return [...new Set([...Object.keys(left!), ...Object.keys(right!)])].flatMap(
    (key) =>
      differences(left![key], right![key], path ? `${path}.${key}` : key),
  );
}

function main(): void {
  const args = process.argv.slice(2);
  const lower = args.includes('--lower');
  const checks: Record<string, () => string[]> = {
    docs,
    imports,
    lines: () => lines(lower),
    tokens: () => tokens(lower),
    contract,
  };
  const names = args.filter((arg) => arg !== '--lower');
  if (!names.length || names.some((name) => !(name in checks)))
    throw new Error(`Expected ${Object.keys(checks).join(', ')} [--lower]`);
  for (const name of names) {
    const problems = checks[name]!();
    process.stdout.write(
      `${name}: ${problems.length ? `${problems.length} problem(s)` : 'ok'}\n${problems.map((problem) => `  ${problem}\n`).join('')}`,
    );
    if (problems.length) process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
