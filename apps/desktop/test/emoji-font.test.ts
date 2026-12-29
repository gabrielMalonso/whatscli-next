import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { bringEmoji } from '../scripts/emoji-font.ts';

const right = 'the right font';
const sha256 = createHash('sha256').update(right).digest('hex');

/** A server that gives these answers, one to each request, and a folder for the font. */
async function place(context: TestContext, ...answers: (string | null)[]) {
  const folder = mkdtempSync(join(tmpdir(), 'emoji-font-'));
  let asked = 0;
  const server = createServer((_, response) => {
    const answer = answers[asked++] ?? null;
    if (answer === null) response.writeHead(503).end();
    else response.end(answer);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  context.after(() => {
    server.close();
    rmSync(folder, { recursive: true });
  });
  const { port } = server.address() as AddressInfo;
  const path = join(folder, 'emoji.ttf');
  return {
    path,
    folder,
    asked: () => asked,
    bring: () =>
      bringEmoji({ url: `http://127.0.0.1:${port}/`, path, sha256 }, 1),
  };
}

test('the font comes once, and the next build needs no network', async (context) => {
  const { path, folder, asked, bring } = await place(context, null, right);
  await bring();
  assert.equal(readFileSync(path, 'utf8'), right);
  await bring();
  assert.equal(asked(), 2);
  assert.deepEqual(readdirSync(folder), ['emoji.ttf']);
});

test('another file never takes its place, and the build stops with what to do', async (context) => {
  const { path, bring } = await place(context, 'one', 'two', 'three');
  writeFileSync(path, 'an old font');
  await assert.rejects(bring(), (error: Error) => {
    assert.match(error.message, /not built without it/);
    assert.ok(error.message.includes(path) && error.message.includes(sha256));
    assert.match(String(error.cause), /another one/);
    return true;
  });
  assert.equal(readFileSync(path, 'utf8'), 'an old font');
});
