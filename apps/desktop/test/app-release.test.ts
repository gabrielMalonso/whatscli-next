import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import {
  promote,
  publicKeyOf,
  publish,
  readVersion,
} from '../scripts/app-release.ts';
import { UpdateKey } from './update-key.ts';

const commit = 'c'.repeat(40);
const updateKey = new UpdateKey();
const otherKey = new UpdateKey();

type Release = {
  draft: boolean;
  prerelease: boolean;
  target: string;
  files: Map<string, Buffer>;
};

/** An invented Mac and an invented GitHub: no program runs, and nothing leaves this computer. */
class World {
  readonly releases = new Map<string, Release>();
  readonly target: string;
  /** What was asked of GitHub and changes it, in order. */
  readonly writes: string[] = [];
  readonly said: string[] = [];
  /** The steps that take minutes. */
  readonly ran: string[] = [];
  latest = '';
  changed = '';
  head = commit;
  place = 'identical';
  checks = ['success'];
  tags: string[] = [];
  inside = '0.2.0';
  /** A command that begins so fails. */
  broken = 'nothing';
  /** The half that is in the app, and the one that signs. */
  publicKey = updateKey.publicKey;
  inApp = updateKey.publicKey;
  signer = updateKey;
  /** What GitHub gives back of a file. */
  give = (file: Buffer): Buffer => file;

  constructor(context: TestContext) {
    this.target = mkdtempSync(join(tmpdir(), 'app-release-'));
    context.after(() => rmSync(this.target, { recursive: true }));
  }

  release(tag: string, more: Partial<Release> = {}): Release {
    const release = {
      draft: false,
      prerelease: true,
      target: commit,
      files: new Map<string, Buffer>(),
      ...more,
    };
    this.releases.set(tag, release);
    return release;
  }

  private edit(tag: string, args: string[]): void {
    const release = this.releases.get(tag);
    assert.ok(release, tag);
    if (args.includes('--draft=false')) {
      release.draft = false;
      this.tags.push(tag);
    }
    if (args.includes('--prerelease=false')) release.prerelease = false;
    if (args.includes('--latest')) this.latest = tag;
  }

  private gh(args: string[]): string {
    const [group, action = '', tag = ''] = args;
    const after = (name: string) => args[args.indexOf(name) + 1]!;
    if (group === 'release') {
      if (action !== 'download') this.writes.push(`${action} ${tag}`);
      if (action === 'create') {
        const files = args
          .filter((one) => one.startsWith(this.target))
          .filter((path) => path !== after('--notes-file'))
          .map((path) => [basename(path), readFileSync(path)] as const);
        this.release(tag, {
          draft: args.includes('--draft'),
          prerelease: args.includes('--prerelease'),
          target: after('--target'),
          files: new Map(files),
        });
      } else if (action === 'download')
        for (const [name, file] of this.releases.get(tag)!.files)
          writeFileSync(join(after('--dir'), name), this.give(file));
      else if (action === 'edit') this.edit(tag, args);
      else assert.fail(action);
      return '';
    }
    assert.equal(group, 'api');
    const path = args.find((one) => one.startsWith('repos/'))!;
    const what = path.split('/').slice(3).join('/');
    if (what === '') return 'true';
    if (what.startsWith('releases?'))
      return Array.from(this.releases, ([tag_name, { draft, prerelease }]) =>
        JSON.stringify({ tag_name, draft, prerelease }),
      ).join('\n');
    if (what === 'releases/latest') return this.latest;
    if (what.startsWith('git/matching-refs')) return this.tags.join('\n');
    if (what.startsWith('compare/')) return this.place;
    if (what.endsWith('/check-runs')) return this.checks.join('\n');
    if (what.startsWith('commits/app-v'))
      return this.releases.get(what.slice('commits/'.length))!.target;
    return assert.fail(what);
  }

  private make(file: string, args: string[]): void {
    const to = args.at(-1)!;
    if (file === 'ditto' || args[0] === '-xzf') {
      const app = file === 'ditto' ? to : join(to, 'WhatsNext.app');
      mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
      const program = join(app, 'Contents/MacOS/whatscli-desktop');
      writeFileSync(program, `a program with ${this.inApp} in it`);
    } else if (file === 'tar')
      writeFileSync(args[args.indexOf('-czf') + 1]!, 'the app');
  }

  private answer(file: string, args: string[]): string {
    if (file === 'gh') return this.gh(args);
    if (file === 'git') return args[0] === 'status' ? this.changed : this.head;
    if (file === 'plutil') return this.inside;
    return '';
  }

  private run(file: string, args: string[]): void {
    const command = [file, ...args].join(' ');
    if (command.startsWith(this.broken)) throw new Error(`${command} failed`);
  }

  readonly tools = {
    ask: (file: string, args: string[]) => {
      this.run(file, args);
      this.make(file, args);
      const stderr = file.endsWith('spctl')
        ? `${args.at(-1)}: accepted\nsource=Notarized Developer ID\n`
        : '';
      return { stdout: this.answer(file, args), stderr };
    },
    show: (file: string, args: string[], env?: Record<string, string>) => {
      this.run(file, args);
      if (args[1] === 'signer') {
        assert.equal(env!.TAURI_SIGNING_PRIVATE_KEY_PATH, '/fictional/key');
        const version = args[args.indexOf('--app-version') + 1]!;
        return this.signer.sign(args.at(-1)!, version);
      }
      this.ran.push(args.at(-1)!);
      if (args[0] === 'app:dmg') {
        const folder = join(this.target, 'release/bundle/dmg');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'WhatsNext.dmg'), 'the image');
      }
      if (args[0] === 'e2e:bundle')
        assert.match(env!.WHATSCLI_APP!, /opened\/WhatsNext\.app$/);
    },
    say: (text: string) => {
      this.said.push(text);
    },
  };

  publish(
    more: { rehearse?: boolean; notes?: string; key?: string } = {},
  ): void {
    const { key = '/fictional/key', ...rest } = more;
    publish({
      tools: this.tools,
      target: this.target,
      publicKey: this.publicKey,
      key: { path: key, password: '' },
      version: '0.2.0',
      notes: 'Agora o app abre mais rápido.',
      rehearse: false,
      ...rest,
    });
  }

  promote(version = '0.2.0', rehearse = false): void {
    const { tools, target, publicKey } = this;
    promote({ tools, target, publicKey, version, rehearse });
  }
}

test('a version goes out as a pre-release only after its draft was checked, and the same files then go to everyone', (context) => {
  const world = new World(context);
  world.release('emoji-font-1');
  world.release('app-v0.1.0', { prerelease: false });
  world.tags = ['app-v0.1.0'];
  world.latest = 'app-v0.1.0';
  world.publish();
  assert.deepEqual(world.ran.slice(-2), ['app:dmg', 'e2e:bundle']);
  assert.deepEqual(world.writes, ['create app-v0.2.0', 'edit app-v0.2.0']);
  const release = world.releases.get('app-v0.2.0')!;
  assert.deepEqual([release.draft, release.prerelease], [false, true]);
  assert.equal(release.target, commit);
  assert.deepEqual([...release.files.keys()].toSorted(), [
    'SHA256SUMS',
    'WhatsNext.app.tar.gz',
    'WhatsNext.app.tar.gz.sig',
    'WhatsNext.dmg',
    'latest.json',
  ]);
  const { version, platforms } = JSON.parse(
    String(release.files.get('latest.json')),
  );
  assert.equal(version, '0.2.0');
  assert.deepEqual(platforms['darwin-aarch64'], {
    signature: String(release.files.get('WhatsNext.app.tar.gz.sig')),
    url: 'https://github.com/gabrielMalonso/whatscli-next/releases/download/app-v0.2.0/WhatsNext.app.tar.gz',
  });
  assert.equal(world.latest, 'app-v0.1.0');

  const { files } = release;
  world.promote('0.2.0', true);
  assert.equal(release.prerelease, true);
  world.promote();
  assert.equal(release.prerelease, false);
  assert.equal(release.files, files);
  assert.equal(world.latest, 'app-v0.2.0');
  assert.equal(world.ran.filter((one) => one === 'app:dmg').length, 1);
});

const refusals: [string, RegExp, (world: World) => void][] = [
  ['a changed file', /not in the commit/, (w) => (w.changed = ' M src/a.ts')],
  ['a commit outside main', /not in main/, (w) => (w.place = 'ahead')],
  ['a red CI', /did not pass/, (w) => (w.checks = ['success', 'failure'])],
  ['a CI that still runs', /did not pass/, (w) => (w.checks = ['in_progress'])],
  ['a CI that never ran', /never ran/, (w) => (w.checks = [])],
  [
    'a version that is out',
    /not newer than 0\.2\.0/,
    (w) => w.release('app-v0.2.0'),
  ],
  [
    'a version older than the last one',
    /not newer than 0\.10\.0/,
    (w) => w.release('app-v0.10.0'),
  ],
  [
    'a version whose release was deleted',
    /not newer than 0\.2\.0/,
    (w) => (w.tags = ['app-v0.2.0']),
  ],
  [
    'a draft that was left behind',
    /did not go out.*gh release delete app-v0\.1\.9/,
    (w) => w.release('app-v0.1.9', { draft: true }),
  ],
  [
    'a font that would be the latest release',
    /emoji-font-2 is not a version of the app/,
    (w) => w.release('emoji-font-2', { prerelease: false }),
  ],
  ['an account without GitHub', /failed/, (w) => (w.broken = 'gh api')],
];
for (const [what, why, prepare] of refusals)
  test(`nothing is made with ${what}`, (context) => {
    const world = new World(context);
    prepare(world);
    assert.throws(() => world.publish(), why);
    assert.deepEqual([world.ran, world.writes], [[], []]);
  });

test('nothing is made without both halves of the key of the updates', (context) => {
  const world = new World(context);
  assert.throws(() => world.publish({ key: '' }), /UPDATE_KEY/);
  world.publicKey = '';
  assert.throws(() => world.publish(), /has no key.*docs\/releasing\.md/);
  assert.throws(() => world.publish({ rehearse: true }), /has no key/);
  world.publicKey = otherKey.publicKey;
  assert.throws(() => world.publish(), /not signed with the key/);
  assert.deepEqual([world.ran, world.writes], [[], []]);
});

test('an app with the key or the server of a test never goes out', () => {
  const env = { WHATSCLI_UPDATE_TEST_KEY: 'test' };
  assert.throws(() => publicKeyOf(false, 'kept', env), /only for a test/);
  const server = { WHATSCLI_UPDATE_TEST_SERVER: 'http://127.0.0.1:1' };
  assert.throws(() => publicKeyOf(false, 'kept', server), /only for a test/);
  assert.equal(publicKeyOf(true, 'kept', env), 'test');
  assert.equal(publicKeyOf(false, 'kept\n', {}), 'kept');
});

test('nothing is made without notes, or with a version that is not three numbers', (context) => {
  const world = new World(context);
  assert.throws(() => world.publish({ notes: ' \n' }), /notes/);
  for (const version of ['0.2', '0.2.0-beta.1', 'v0.2.0', '0.02.0'])
    assert.throws(() => world.promote(version), /three numbers/);
  assert.deepEqual([world.ran, world.writes], [[], []]);
});

const failures: [string, (world: World) => void][] = [
  ['the build', (w) => (w.broken = 'pnpm app:dmg')],
  ['the old database', (w) => (w.broken = 'pnpm e2e:bundle')],
  ['the signature', (w) => (w.broken = 'codesign')],
  ['the notarization', (w) => (w.broken = 'xcrun stapler')],
  ['Gatekeeper', (w) => (w.broken = '/usr/sbin/spctl')],
  ['the version inside the app', (w) => (w.inside = '0.1.0')],
  ['the key inside the app', (w) => (w.inApp = otherKey.publicKey)],
];
for (const [what, prepare] of failures)
  test(`GitHub gets nothing when ${what} fails`, (context) => {
    const world = new World(context);
    prepare(world);
    assert.throws(() => world.publish());
    assert.deepEqual(world.writes, []);
  });

test('GitHub gets nothing when the files changed during the build', (context) => {
  const world = new World(context);
  const { show } = world.tools;
  world.tools.show = (...args) => {
    show(...args);
    world.head = 'd'.repeat(40);
  };
  assert.throws(() => world.publish(), /Another commit/);
  assert.deepEqual(world.writes, []);
});

const halves: [string, RegExp, (world: World) => void][] = [
  [
    'comes back different',
    /is not the file that was made/,
    (w) => (w.give = (file) => Buffer.concat([file, Buffer.from('!')])),
  ],
  ['cannot be sent', /failed/, (w) => (w.broken = 'gh release create')],
  ['does not come back', /failed/, (w) => (w.broken = 'gh release download')],
];
for (const [what, why, prepare] of halves)
  test(`at most a draft is left when the image ${what}`, (context) => {
    const world = new World(context);
    prepare(world);
    assert.throws(
      () => world.publish(),
      (error: Error) => {
        assert.match(error.message, /Nothing was published.*gh release delete/);
        assert.match(String(error.cause), why);
        return true;
      },
    );
    assert.ok(!world.writes.some((write) => write.startsWith('edit')));
    for (const { draft } of world.releases.values()) assert.ok(draft);
  });

test('a rehearsal makes and tests everything, also outside main, and GitHub gets nothing', (context) => {
  const world = new World(context);
  world.place = 'diverged';
  world.publish({ rehearse: true });
  assert.deepEqual(world.ran.slice(-2), ['app:dmg', 'e2e:bundle']);
  assert.deepEqual(world.writes, []);
  assert.match(world.said.join('\n'), /not in main[^]*wrote nothing on GitHub/);
  world.changed = '?? new.ts';
  assert.throws(() => world.publish({ rehearse: true }), /not in the commit/);
});

test('only what is out for who tests, whole and newer than what everyone has, goes to everyone', (context) => {
  const world = new World(context);
  assert.throws(() => world.promote(), /not out for who tests/);
  world.release('app-v0.2.0', { draft: true });
  assert.throws(() => world.promote(), /not out for who tests/);
  world.releases.clear();
  world.publish();
  const written = world.writes.length;
  const { files } = world.releases.get('app-v0.2.0')!;
  const image = files.get('WhatsNext.dmg')!;
  files.set('WhatsNext.dmg', Buffer.from('another image'));
  assert.throws(() => world.promote(), /not the file that was made/);
  files.set('WhatsNext.dmg', image);
  world.publicKey = otherKey.publicKey;
  assert.throws(() => world.promote(), /not signed with the key/);
  world.publicKey = updateKey.publicKey;
  files.set('extra.zip', image);
  assert.throws(() => world.promote(), /extra\.zip is not the file/);
  files.delete('extra.zip');
  world.release('app-v0.3.0', { prerelease: false });
  assert.throws(() => world.promote(), /not newer than 0\.3\.0/);
  world.releases.delete('app-v0.3.0');
  assert.equal(world.writes.length, written);
  world.promote();
  assert.throws(() => world.promote(), /already for everyone/);
});

test('the number of the version is only in Cargo.toml', () => {
  assert.match(
    readVersion(readFileSync('Cargo.toml', 'utf8')),
    /^\d+\.\d+\.\d+$/,
  );
  const version = (path: string): unknown =>
    JSON.parse(readFileSync(path, 'utf8')).version;
  assert.equal(version('package.json'), undefined);
  assert.equal(version('src-tauri/tauri.conf.json'), undefined);
  assert.match(
    readFileSync('src-tauri/Cargo.toml', 'utf8'),
    /^version\.workspace = true$/m,
  );
});
