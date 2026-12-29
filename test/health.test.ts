import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  brokenLinks,
  cites,
  compare,
  cycles,
  differences,
  reaches,
  runtimeImports,
  testNames,
  unmapped,
  type Graph,
} from '../scripts/health.js';
import { judge, readTap } from '../scripts/prove.js';
import { areas } from '../scripts/verify.js';

test('a citation needs a test of that name, also when a table generates it', () => {
  const [fixed, table] = testNames(
    'fictional.test.ts',
    "test('keeps the key', f); for (const name of ['read']) test(`${name} is refused`, f);",
  );
  const cited = (citation: string, name = table!) =>
    cites(citation, name, "['read']");
  assert.ok(cited('keeps the key', fixed!));
  assert.ok(!cited('keeps the keys', fixed!));
  assert.ok(cited('read is refused'));
  assert.ok(!cited('archive is refused'), 'the row no longer exists');
  assert.ok(cited('…is refused'));
  assert.ok(cited('keeps … key', fixed!));
  assert.ok(!cited('keeps … lock', fixed!));
});

test('links need their file and heading', () => {
  const text =
    '# A `b` title\n[ok](#a-b-title) [web](https://example.com) [gone](gone.md) [part](#other)';
  assert.deepEqual(brokenLinks('README.md', text), [
    'README.md: gone.md does not exist',
    'README.md: #other has no such heading',
  ]);
});

test('the source map names every module', () => {
  const map = '[store.ts](../../src/store.ts), `src/named.ts`';
  assert.deepEqual(
    unmapped(['src/store.ts', 'src/named.ts'], map).map(
      (problem) => problem.split(' ')[1],
    ),
    ['src/named.ts'],
  );
});

test('boundaries and cycles follow only imports that run', () => {
  const source = `import type { A } from './a.js'; import { b } from './b.js';
    export * from './c.js'; const d = () => import('./d.js');`;
  assert.deepEqual(runtimeImports('fictional.ts', source), [
    { target: './b.js', dynamic: false },
    { target: './c.js', dynamic: false },
    { target: './d.js', dynamic: true },
  ]);
  const graph: Graph = new Map([
    ['cli', [{ target: 'rpc', dynamic: false }]],
    [
      'rpc',
      [
        { target: 'cli', dynamic: false },
        { target: 'daemon', dynamic: true },
      ],
    ],
    ['daemon', [{ target: 'baileys/lib', dynamic: false }]],
  ]);
  assert.equal(reaches(graph, 'cli', ['baileys'], false), undefined);
  assert.deepEqual(reaches(graph, 'cli', ['baileys'], true), [
    'cli',
    'rpc',
    'daemon',
    'baileys/lib',
  ]);
  assert.deepEqual(cycles(graph), [['cli', 'rpc']]);
});

test('a limit stops growth and never a decrease', () => {
  const measured = { same: 5, grown: 6, less: 3, added: 9 };
  const limits = { same: 5, grown: 5, less: 5, removed: 5 };
  const { problems, lower } = compare(measured, limits, 'lines', 8);
  assert.deepEqual(
    problems.map((problem) => problem.split(':')[0]),
    ['grown', 'added', 'removed'],
  );
  assert.deepEqual(lower, { same: 5, less: 3 });
});

test('contract differences name the field', () => {
  assert.deepEqual(
    differences({ chat: { jid: 1 } }, { chat: { jid: 1, joined: {} } }),
    ['chat.joined'],
  );
});

test('verify picks what a change can break', () => {
  const none = { cli: false, tui: false, desktop: false, rust: false };
  assert.deepEqual(areas(['docs/README.md', 'apps/tui/README.md']), none);
  assert.deepEqual(areas(['src/store.ts']), { ...none, cli: true, tui: true });
  assert.deepEqual(areas(['test/cli.test.ts']), { ...none, cli: true });
  assert.deepEqual(areas(['apps/desktop/src/App.tsx']), {
    ...none,
    desktop: true,
  });
  assert.deepEqual(areas(['eslint.shared.mjs']), {
    cli: true,
    tui: true,
    desktop: true,
    rust: false,
  });
  assert.deepEqual(
    areas(['apps/desktop/crates/fictional-server/tests/cli-shapes.json']),
    { cli: false, tui: true, desktop: true, rust: true },
  );
});

test('prove accepts only a named test that fails on the old code and passes now', () => {
  const now = readTap('ok 1 - fixed # time=1\nok 2 - other\n');
  assert.deepEqual([...now.values()], [true, true]);
  const passes = new Map([['fixed', true]]);
  const fails = new Map([['fixed', false]]);
  const unloadable = new Map([['dist/test/new.test.js', false]]);
  assert.equal(judge(fails, passes).code, 0);
  assert.equal(judge(passes, passes).code, 1);
  assert.equal(judge(fails, fails).code, 1);
  assert.equal(judge(unloadable, passes).code, 2);
  assert.equal(judge(new Map(), new Map()).code, 1);
});
