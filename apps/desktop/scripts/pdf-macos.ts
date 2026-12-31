/**
 * Checks on macOS that a PDF opens: `pnpm build`, and then
 *
 *   pnpm pdf:macos
 *
 * There is no WebDriver for the app there. So a web view of its own has the pages of an
 * invented PDF, made from the same source as those of the app, with the worker of `dist` and under
 * the two policies of the app. It says whether they are drawn, and whether their words can be
 * selected and found.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { book } from '../e2e/support/pdf.ts';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const workerOf = (folder: string) =>
  readdirSync(folder).filter((name) => /^worker-.*\.js$/.test(name));

const conf = JSON.parse(read('src-tauri/tauri.conf.json')) as {
  app: { security: { csp: string } };
};
const [, workerPolicy] =
  /WORKER_POLICY: HeaderValue =\s*HeaderValue::from_static\("([^"]*)"\)/.exec(
    read('src-tauri/src/main.rs'),
  ) ?? [];
if (!workerPolicy) throw new Error('main.rs has no policy for a worker.');

const script = `
  const refused = [];
  document.addEventListener('securitypolicyviolation', (event) =>
    refused.push(event.violatedDirective + ' ' + event.blockedURI));
  const errors = [];
  addEventListener('error', ({ message }) => errors.push(message));
  const until = async (what, get) => {
    for (let step = 0; step < 200; step++) {
      const got = get();
      if (got) return got;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error('No ' + what + ', ' + document.visibilityState + ', refused: ' + refused + ', errors: ' + errors +
      ', page: ' + document.body.innerHTML.slice(0, 1000));
  };
  await until('page', () => window.show);
  let trouble;
  window.show(${JSON.stringify(book(3).toString('base64'))}).then((why) => (trouble = why));
  await until('pages', () => trouble || (document.querySelector('.pages canvas') && document.querySelector('.words > span')));
  if (trouble) return JSON.stringify({ trouble, refused });
  const canvas = document.querySelector('.pages canvas');
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0;
  for (let at = 0; at < data.length; at += 4)
    if (data[at] + data[at + 1] + data[at + 2] < 720) ink++;
  const [span] = document.querySelectorAll('.words > span');
  const { width, height } = span.getBoundingClientRect();
  getSelection().selectAllChildren(span);
  const clipboard = new DataTransfer();
  document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: clipboard }));
  dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, cancelable: true }));
  const input = await until('search', () => document.querySelector('[role=searchbox]'));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'balao, pagina 3');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await until('mark', () => CSS.highlights.get('pdf-current')?.size);
  return JSON.stringify({
    trouble,
    refused,
    ink: ink / (data.length / 4),
    word: { width, height },
    copied: clipboard.getData('text/plain'),
    found: Array.from(CSS.highlights.get('pdf-current'), String),
    count: document.querySelector('.finding [role=status]').textContent,
  });`;

const folder = mkdtempSync(join(tmpdir(), 'pdf-'));
try {
  writeFileSync(join(folder, 'script.js'), script);
  await build({
    root,
    configFile: join(root, 'vite.config.ts'),
    logLevel: 'warn',
    build: {
      outDir: folder,
      emptyOutDir: false,
      rolldownOptions: { input: join(root, 'scripts/pdf-macos.html') },
    },
  });
  const assets = join(folder, 'assets');
  const [worker] = workerOf(assets);
  if (!worker || !workerOf(join(root, 'dist/assets')).includes(worker))
    throw new Error('It is not the worker of `dist`. Run `pnpm build` before.');
  cpSync(join(root, 'dist/assets', worker), join(assets, worker));
  const { stdout, stderr, status, error } = spawnSync(
    'xcrun',
    [
      'swift',
      join(root, 'scripts/web-view-macos.swift'),
      assets,
      join(folder, 'scripts/pdf-macos.html'),
      join(folder, 'script.js'),
      JSON.stringify({
        'text/html': conf.app.security.csp,
        'text/javascript': workerPolicy,
      }),
    ],
    { encoding: 'utf8', timeout: 180_000 },
  );
  if (error) throw error;
  if (status !== 0) throw new Error(`The web view did not answer.\n${stderr}`);
  process.stdout.write(stdout);
  const said = JSON.parse(stdout) as {
    trouble: string | null;
    refused: string[];
    ink: number;
    word: { width: number; height: number };
    copied: string;
    found: string[];
    count: string;
  };
  const wrong = [
    said.trouble && `It does not open: ${said.trouble}`,
    said.refused.length && `Refused: ${said.refused.join(', ')}`,
    !(said.ink > 0.3) && 'The page is not drawn',
    !(said.word?.width > 100 && said.word.height > 10) &&
      'Its words are not over it',
    said.copied !== 'Clube do Balão, página 1' && 'Its words are not copied',
    said.found?.join() !== 'Balão, página 3' && 'Its words are not found',
    said.count !== '1 de 1' && 'The search does not say how many there are',
  ].filter(Boolean);
  if (wrong.length) throw new Error(wrong.join('\n'));
  process.stdout.write('A PDF opens, and its words are copied and found\n');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
