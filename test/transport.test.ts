import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseRequest, RequestError } from '../src/protocol.js';
import { fakeDaemon, runCli, temporary } from './helpers.js';

const group = '120363000000000001@g.us';

test('CLI/RPC download preserves the exact message identity through parsing', async (t) => {
  const directory = temporary();
  const parsed: ReturnType<typeof parseRequest>[] = [];
  // Selecting the stored message is the runtime's job, tested in context.test.ts.
  await fakeDaemon(t, directory, (request) => {
    parsed.push(parseRequest(JSON.stringify(request)));
    return { ok: true, data: {} };
  });
  const invoke = (...args: string[]) =>
    runCli(directory, ['download', ...args]);
  const path = join(directory, 'download.bin');
  for (const key of [
    {},
    { fromMe: true },
    { fromMe: false, participant: '123450001@lid' },
  ]) {
    const { code, result, stderr } = await invoke(
      '--jid',
      group,
      '--id',
      'fictional-document',
      '--out',
      path,
      ...(key.fromMe === undefined ? [] : ['--from-me', String(key.fromMe)]),
      ...(key.participant ? ['--participant', key.participant] : []),
    );
    assert.equal(code, 0, JSON.stringify(result) + stderr);
    assert.deepEqual(parsed.at(-1)?.command, {
      command: 'download',
      jid: group,
      messageId: 'fictional-document',
      path,
      ...key,
    });
  }
  assert.equal(
    new Set(parsed.map((request) => request.id)).size,
    parsed.length,
  );
  const before = parsed.length;
  const refused = await invoke(
    '--jid',
    group,
    '--out',
    join(directory, 'missing-id.bin'),
  );
  assert.equal(refused.code, 1);
  assert.equal(
    parsed.length,
    before,
    'a missing CLI --id must fail before RPC',
  );
});

test('download wire requires a messageId independently of correlation', () => {
  const directory = temporary();
  const command = {
    command: 'download',
    jid: group,
    path: join(directory, 'never-created.bin'),
    fromMe: true,
  };
  for (const messageId of [undefined, null, '', 123]) {
    assert.throws(
      () =>
        parseRequest(
          JSON.stringify({ id: 'fictional-document', ...command, messageId }),
        ),
      (error) =>
        error instanceof RequestError &&
        error.id === 'fictional-document' &&
        /messageId/.test(error.message),
    );
  }
  const explicit = { ...command, messageId: 'fictional-document' };
  assert.equal(
    parseRequest(JSON.stringify({ id: 'separate-correlation', ...explicit }))
      .command.command,
    'download',
  );
  for (const id of [undefined, null, '', 'x'.repeat(201)]) {
    assert.throws(
      () => parseRequest(JSON.stringify({ id, ...explicit })),
      RequestError,
    );
  }
});
