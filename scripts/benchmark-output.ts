import { Tiktoken } from 'js-tiktoken/lite';
import o200k from 'js-tiktoken/ranks/o200k_base';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatResponse } from '../src/response.js';
import { Store } from '../src/store.js';
import {
  publicResponse,
  responseFixtures,
} from '../test/fixtures/responses.js';

// Ranks are bundled in the pinned devDependency; no network or model/API calls.
const tokenizer = new Tiktoken(o200k);
const measure = (value: unknown) => ({
  tokens: tokenizer.encode(JSON.stringify(value), [], []).length,
});
const scenarios = responseFixtures.map(({ name, action, response }) => ({
  scenario: name,
  compact: measure(formatResponse(action, response)),
}));
/**
 * A typical unread triage page (fictional): 20 unread rows, of which status,
 * 7 groups and 12 direct chats (9 LID, 3 PN; few names), with who each direct
 * row is and its last message.
 */
function triage() {
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), 'benchmark-triage-'),
  );
  const store = new Store(directory);
  try {
    const at = 1700000000;
    store.observeChat({
      id: 'status@broadcast',
      unreadCount: 3,
      conversationTimestamp: at + 100,
    });
    for (let i = 0; i < 7; i++)
      store.observeChat({
        id: `12036300000000000${i}@g.us`,
        name: `Fictional group ${i}`,
        unreadCount: 2,
        conversationTimestamp: at + 90 - i * 7,
      });
    for (let i = 0; i < 12; i++) {
      const lid = i < 9;
      const jid = lid ? `12345000${i}@lid` : `120255501${i}@s.whatsapp.net`;
      store.observeChat({
        id: jid,
        unreadCount: 1,
        conversationTimestamp: at + 95 - i * 7,
      });
      if (lid && i < 5)
        store.observeMapping(
          `120255502${i}@s.whatsapp.net`,
          jid,
          'lid-mapping.update',
        );
      if (i % 3 !== 2)
        store.observeContact(
          lid
            ? { id: jid, notify: `Fictional person ${i}` }
            : { id: jid, name: `Fictional contact ${i}` },
          'contacts.update',
        );
      for (const [n, fromMe] of [
        [0, i % 3 === 0],
        [1, false],
      ] as const)
        store.observeMessage({
          key: { remoteJid: jid, id: `FICTIONAL-${i}-${n}`, fromMe },
          messageTimestamp: at + 90 - i * 7 + n,
          message: { conversation: `Fictional message ${i}.${n}, olá!` },
        });
    }
    const data = store.chats(20, 0, { unread: true, kinds: ['direct'] }, [
      'contact',
      'last-message',
    ]);
    return { enriched: measure(formatResponse('chats', publicResponse(data))) };
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

process.stdout.write(
  JSON.stringify(
    {
      help: measure(
        JSON.parse(
          execFileSync(process.execPath, ['dist/src/cli.js', 'help'], {
            encoding: 'utf8',
          }),
        ),
      ),
      scenarios,
      triage: triage(),
    },
    null,
    2,
  ) + '\n',
);
