import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WAMessage, WASocket } from 'baileys';
import type { RequestRecord } from '../src/store.js';
import { generateFixtures } from './sdk-shapes/fixtures.js';
import type { Fixture } from './sdk-shapes/fixtures.js';
import { GROUP, T0, jids } from './sdk-shapes/harness.js';
import { cliRuntime, withKeyId } from './sdk-shapes/ingest.js';
import type { MessageView } from './sdk-shapes/ingest.js';
import {
  UPDATE_GUIDANCE,
  entryOf,
  readSnapshot,
  shapeDiff,
} from './sdk-shapes/snapshot.js';

// Each fixture is what the pinned SDK emitted for fictional input, offline.
// First: its shape still matches the committed snapshot. Second: the CLI
// runtime ingests the same live objects into the expected public projection.
const fixtures = await generateFixtures();
const committed = readSnapshot();
const byName = new Map(fixtures.map((fixture) => [fixture.name, fixture]));

for (const fixture of fixtures)
  test(`SDK shape: ${fixture.name}`, () => {
    const entry = committed[fixture.name];
    assert.ok(entry, `No committed shape. ${UPDATE_GUIDANCE}`);
    const generated = entryOf(fixture);
    const diff = shapeDiff(entry.shape, generated.shape);
    assert.deepEqual(
      diff,
      [],
      `${fixture.name} changed:\n${diff.join('\n')}\n${UPDATE_GUIDANCE}`,
    );
    assert.equal(
      generated.shape.join('\n'),
      entry.shape.join('\n'),
      `${fixture.name} changed order. ${UPDATE_GUIDANCE}`,
    );
    assert.equal(generated.input, entry.input, UPDATE_GUIDANCE);
  });

test('SDK shape: every committed shape still has a fixture', () => {
  assert.deepEqual(
    Object.keys(committed).filter((name) => !byName.has(name)),
    [],
    UPDATE_GUIDANCE,
  );
});

/** Steps up to and including the first one `match` accepts, then the rest. */
const split = (
  steps: Fixture['steps'],
  match: (step: Fixture['steps'][number]) => boolean,
): [Fixture['steps'], Fixture['steps']] => {
  const n = steps.findIndex(match);
  assert.ok(n >= 0, 'No matching step');
  return [steps.slice(0, n + 1), steps.slice(n + 1)];
};
const upsertOf = (id: string) => (step: Fixture['steps'][number]) =>
  step.event === 'messages.upsert' &&
  (step.data as { messages: WAMessage[] }).messages.some(
    (message) => message.key.id === id,
  );
const text = (messages: MessageView[]) =>
  Object.fromEntries(messages.map((message) => [message.id, message.text]));
const mapping = async (cli: ReturnType<typeof cliRuntime>, jid: string) =>
  (
    (await cli.execute({ command: 'contact', jid })) as {
      mapping: { status: string; pn: string; lid: string };
    }
  ).mapping;

/** What the CLI makes of each fixture. Every fixture needs one. */
const ingestion: Record<string, (fixture: Fixture) => Promise<void> | void> = {
  async 'inbound-lid-text'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      assert.deepEqual(text(await cli.messages(jids.anaLid)), {
        'FICTIONAL-LID-TEXT': 'Olá',
      });
      const chat = await cli.chat(jids.anaLid);
      assert.equal(chat?.unread, true);
      assert.deepEqual(chat?.latestIncoming, {
        id: 'FICTIONAL-LID-TEXT',
        timestamp: T0,
        available: true,
      });
      // remoteJidAlt is evidence of the PN for this LID; nothing is derived.
      const known = await mapping(cli, jids.anaLid);
      assert.deepEqual(
        [known.status, known.pn, known.lid],
        ['known', jids.anaPn, jids.anaLid],
      );
    } finally {
      await cli.close();
    }
  },
  async 'inbound-pn-text'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      // A PN-addressed message stays under the PN conversation.
      assert.deepEqual(text(await cli.messages(jids.anaPn)), {
        'FICTIONAL-PN-TEXT': 'Oi pelo número',
      });
      assert.deepEqual(await cli.messages(jids.anaLid), []);
      assert.equal((await cli.chat(jids.anaPn))?.unread, true);
      const known = await mapping(cli, jids.anaPn);
      assert.equal(known.status, 'known');
      assert.equal(known.lid, jids.anaLid);
    } finally {
      await cli.close();
    }
  },
  async 'inbound-group-lid-participant'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      const [message] = await cli.messages(GROUP);
      assert.equal(message?.text, 'Oi, grupo');
      assert.equal(message?.participant, jids.anaLid);
      const known = await mapping(cli, jids.anaLid);
      assert.equal(known.status, 'known');
      assert.equal(known.pn, jids.anaPn);
    } finally {
      await cli.close();
    }
  },
  async 'plain-edit'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      // The edit lands on the original row; the envelope is no message.
      assert.deepEqual(text(await cli.messages(jids.anaLid)), {
        'FICTIONAL-EDIT-PLAIN': 'Olá, editado',
      });
    } finally {
      await cli.close();
    }
  },
  // #79: the SDK rewrites the decrypted target key into the account's
  // perspective; the CLI must still find Ana's original message.
  async 'encrypted-edit'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      assert.deepEqual(text(await cli.messages(jids.anaLid)), {
        'FICTIONAL-EDIT-ENCRYPTED': 'Olá, editado em segredo',
      });
    } finally {
      await cli.close();
    }
  },
  async revoke({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      const revoked = (await cli.messages(jids.anaLid)).find(
        (message) => message.id === 'FICTIONAL-REVOKED',
      );
      assert.equal(revoked?.text, null);
      assert.equal(revoked?.stubType, 1);
      assert.deepEqual(
        { ...(revoked?.deletion as object), observedAt: null },
        { status: 'deleted', source: 'revoke', observedAt: null },
      );
      // A revoked message is not the latest readable incoming message.
      assert.equal((await cli.chat(jids.anaLid))?.latestIncoming, null);
    } finally {
      await cli.close();
    }
  },
  async reaction({ steps }) {
    const cli = cliRuntime({
      seed: (store) =>
        store.observeMessage({
          key: {
            remoteJid: jids.anaLid,
            id: 'FICTIONAL-ACCOUNT-SENT',
            fromMe: true,
          },
          messageTimestamp: T0 - 60,
          message: { conversation: 'Enviada pela conta' },
        }),
    });
    try {
      cli.replay(steps);
      const messages = await cli.messages(jids.anaLid);
      const reactions = (id: string) =>
        (messages.find((message) => message.id === id)?.reactions ??
          []) as Record<string, unknown>[];
      const ana = {
        emoji: '👍',
        fromMe: false,
        sender: null,
        timestamp: T0 + 30,
      };
      // Each reaction attaches to its target, in either perspective.
      assert.deepEqual(reactions('FICTIONAL-REACTED'), [ana]);
      assert.deepEqual(reactions('FICTIONAL-ACCOUNT-SENT'), [ana]);
      assert.equal(
        (await cli.chat(jids.anaLid))?.latestIncoming?.id,
        'FICTIONAL-REACTED',
      );
    } finally {
      await cli.close();
    }
  },
  async 'ciphertext-then-retry'({ steps }) {
    const cli = cliRuntime();
    try {
      const [stub, retry] = split(steps, upsertOf('FICTIONAL-UNDECRYPTABLE'));
      cli.replay(stub);
      const before = await cli.chat(jids.anaLid);
      assert.deepEqual(before?.latestIncoming, {
        id: 'FICTIONAL-UNDECRYPTABLE',
        timestamp: T0,
        available: false,
      });
      cli.replay(retry);
      assert.deepEqual(text(await cli.messages(jids.anaLid)), {
        'FICTIONAL-UNDECRYPTABLE': 'Recuperada',
        'FICTIONAL-BEFORE-LOSS': 'Primeira',
      });
      assert.equal(
        (await cli.chat(jids.anaLid))?.latestIncoming?.available,
        true,
      );
    } finally {
      await cli.close();
    }
  },
  'placeholder-resend': (found) => placeholder(found, 'FICTIONAL-PLACEHOLDER'),
  // #85: the late resend is a decoded WebMessageInfo whose absent stub type
  // reads null from its prototype.
  'placeholder-resend-late': (found) =>
    placeholder(found, 'FICTIONAL-PLACEHOLDER-LATE'),
  async 'history-sync'({ steps }) {
    const cli = cliRuntime();
    try {
      cli.replay(steps);
      assert.deepEqual(
        (await cli.messages(jids.anaLid)).map(({ id, fromMe, status }) => ({
          id,
          fromMe,
          status,
        })),
        [
          { id: 'FICTIONAL-HISTORY-IN', fromMe: false, status: null },
          { id: 'FICTIONAL-HISTORY-OUT', fromMe: true, status: 4 },
        ],
      );
      const ana = await cli.chat(jids.anaLid);
      assert.equal(ana?.unread, true);
      assert.equal(ana?.latestIncoming?.available, true);
      const bob = '12025550102@s.whatsapp.net';
      assert.deepEqual(text(await cli.messages(bob)), {
        'FICTIONAL-HISTORY-ARCHIVED': 'Arquivada',
      });
      const archived = await cli.chat(bob);
      assert.equal(archived?.archived, true);
      assert.equal(archived?.unread, false);
      // The history's mappings and chat pnJid are evidence for the CLI.
      assert.equal((await mapping(cli, jids.anaLid)).pn, jids.anaPn);
    } finally {
      await cli.close();
    }
  },
  async 'app-state-sync'({ steps }) {
    const cli = cliRuntime();
    try {
      const chatsUpdate = (step: Fixture['steps'][number]) =>
        step.event === 'chats.update';
      let rest = steps;
      const expected = [
        { archived: true, unread: null },
        { archived: true, unread: false },
        { archived: false, unread: false },
      ];
      for (const state of expected) {
        const [done, next] = split(rest, chatsUpdate);
        cli.replay(done);
        rest = next;
        const chat = await cli.chat(jids.anaLid);
        assert.deepEqual(
          { archived: chat?.archived, unread: chat?.unread },
          state,
        );
      }
      assert.equal((await mapping(cli, jids.anaLid)).status, 'unknown');
      // pnForLidChatAction: the account's other device records Ana's PN.
      cli.replay(rest);
      const known = await mapping(cli, jids.anaLid);
      assert.equal(known.status, 'known');
      assert.equal(known.pn, jids.anaPn);
    } finally {
      await cli.close();
    }
  },
  async 'app-state-local-echo'({ steps }) {
    const echoes: Record<string, string> = {
      archive: 'FICTIONAL-REQUEST-ARCHIVE',
      markRead: 'FICTIONAL-REQUEST-READ',
    };
    const modifies: Parameters<WASocket['chatModify']>[] = [];
    const cli = cliRuntime({
      seed: (store) => {
        store.observeChat({ id: jids.anaLid, unreadCount: 1, archived: false });
        store.observeMessage({
          key: { remoteJid: jids.anaLid, id: 'FICTIONAL-LAST', fromMe: false },
          messageTimestamp: T0 - 10,
          message: { conversation: 'Última' },
        });
        store.observeMessage({
          key: {
            remoteJid: jids.anaLid,
            id: 'FICTIONAL-REPLY',
            fromMe: true,
          },
          messageTimestamp: T0 - 5,
          message: { conversation: 'Resposta' },
        });
      },
      // The SDK echoes the CLI's own requestId; replay its events with it.
      chatModify: async (emit, ...args) => {
        modifies.push(args);
        const [mod, , options] = args;
        const recorded = echoes['archive' in mod ? 'archive' : 'markRead'];
        emit(
          steps
            .filter(
              (step) =>
                (step.data as { requestId?: string }).requestId === recorded,
            )
            .map((step) => ({
              ...step,
              data: {
                ...(step.data as object),
                requestId: options?.requestId,
              },
            })),
        );
      },
    });
    try {
      for (const command of ['archive', 'mark-read'] as const) {
        const result = (await cli.execute({
          command,
          key: `fictional-${command}`,
          jid: jids.anaLid,
          value: true,
        })) as {
          request: RequestRecord;
          feedback: Record<string, unknown>;
        };
        // An accepted archive is in effect; a read keeps waiting for an
        // observation (docs/decisions.md). The SDK echo is no observation.
        assert.deepEqual(result.feedback, {
          serverResponse: 'version-matched',
          stateObservation: command === 'archive' ? 'accepted' : 'pending',
        });
        assert.equal(
          result.request.appStateResponse?.status,
          'version-matched',
        );
      }
      assert.deepEqual(
        modifies.map(([mod, jid, options]) => [
          Object.keys(mod)[0],
          jid,
          options?.requestId,
        ]),
        [
          ['archive', jids.anaLid, 'fictional-archive'],
          ['markRead', jids.anaLid, 'fictional-mark-read'],
        ],
      );
      // Archive cites the newest second; mark-read the range the fixture
      // passed through the SDK, in WhatsApp Web's shape.
      assert.deepEqual(
        modifies.map(([mod]) =>
          'lastMessages' in mod ? mod.lastMessages : null,
        ),
        [
          [
            {
              key: {
                remoteJid: jids.anaLid,
                id: 'FICTIONAL-REPLY',
                fromMe: true,
              },
              messageTimestamp: T0 - 5,
            },
          ],
          {
            lastMessageTimestamp: T0 - 10,
            messages: [
              {
                key: {
                  remoteJid: jids.anaLid,
                  fromMe: false,
                  id: 'FICTIONAL-LAST',
                },
                timestamp: T0 - 10,
              },
              {
                key: {
                  remoteJid: jids.anaLid,
                  fromMe: true,
                  id: 'FICTIONAL-REPLY',
                },
                timestamp: T0 - 5,
              },
            ],
          },
        ],
      );
      const chat = await cli.chat(jids.anaLid);
      assert.equal(chat?.archived, true);
      assert.equal(chat?.unread, null);
      assert.deepEqual(chat?.pending, {
        unread: { key: 'fictional-mark-read', value: false },
      });
    } finally {
      await cli.close();
    }
  },
  async 'send-receipts'({ steps, returned }) {
    const sdkReturn = returned?.sendMessage as WAMessage;
    const stanza = returned?.stanza as {
      attrs: Record<string, string>;
      participants: string[];
    };
    // The SDK puts the PN on the <message> itself, beside the participants
    // encrypted to Ana's phone and the account's phone (the DSM).
    assert.equal(stanza.attrs.to, jids.anaLid);
    assert.equal(stanza.attrs.peer_recipient_pn, jids.anaPn);
    assert.deepEqual(
      [...stanza.participants].sort(),
      [jids.anaLid, jids.meLid].sort(),
    );
    const destinations: string[] = [];
    const attributes: unknown[] = [];
    const cli = cliRuntime({
      seed: (store) => store.observeChat({ id: jids.anaPn }),
      // The CLI generates its own message ID; the SDK returns it in the key.
      sendMessage: async (jid, _content, options) => {
        destinations.push(jid);
        attributes.push(options?.additionalAttributes);
        return withKeyId(sdkReturn, options?.messageId ?? '');
      },
    });
    try {
      const sent = (await cli.execute({
        command: 'send',
        key: 'fictional-send',
        jid: jids.anaPn,
        text: 'Olá, Ana',
      })) as RequestRecord;
      // The proven route sends to the LID the SDK's usync returned, with the
      // same attributes the fixture gave the SDK.
      assert.deepEqual(destinations, [jids.anaLid]);
      assert.equal(sent.route?.status, 'proven');
      assert.deepEqual(attributes, [{ peer_recipient_pn: jids.anaPn }]);
      const id = sent.messageId!;
      const request = async () =>
        (await cli.execute({
          command: 'request',
          key: 'fictional-send',
        })) as RequestRecord;
      // SDK return is local evidence only; the 1:1 server ack emits nothing.
      assert.equal((await request()).acceptance, 'unknown');
      assert.equal(await cli.chat(jids.anaLid), null);
      const withId = steps.map((step) => ({
        ...step,
        data: (step.data as { key: unknown }[]).map((update) =>
          withKeyId(update, id),
        ),
      }));
      const [delivered, read] = split(
        withId,
        (step) => step.event === 'message-receipt.update',
      );
      cli.replay(delivered);
      const afterDelivery = await request();
      assert.equal(afterDelivery.acceptance, 'server-ack');
      assert.equal(afterDelivery.delivery, 'delivered');
      assert.notEqual(afterDelivery.read, 'read');
      cli.replay(read);
      const final = await request();
      assert.equal(final.delivery, 'delivered');
      assert.equal(final.read, 'read');
      const established = await cli.chat(jids.anaLid);
      assert.equal(established?.existence?.source, 'send-route-server-ack');
    } finally {
      await cli.close();
    }
  },
  // The phone's read-self receipt reads the newest message, also in a group,
  // where the SDK puts the account (the reader) in the key's participant.
  async 'own-device-read'({ steps }) {
    const cli = cliRuntime();
    try {
      const [messages, receipts] = split(
        steps,
        (step) =>
          step.event === 'messages.upsert' &&
          (step.data as { messages: WAMessage[] }).messages.some(
            (message) => message.key.remoteJid === GROUP,
          ),
      );
      cli.replay(messages);
      assert.equal((await cli.chat(jids.anaLid))?.unread, true);
      assert.equal((await cli.chat(GROUP))?.unread, true);
      cli.replay(receipts);
      for (const [jid, id] of [
        [jids.anaLid, 'FICTIONAL-READ-DIRECT'],
        [GROUP, 'FICTIONAL-READ-GROUP'],
      ] as const) {
        const chat = await cli.chat(jid);
        assert.equal(chat?.unread, false, jid);
        assert.deepEqual(chat?.readObservation, {
          source: 'own-device-receipts',
          scope: 'newest-incoming',
          messages: [{ id, timestamp: T0 }],
          readAt: T0 + 5,
        });
      }
    } finally {
      await cli.close();
    }
  },
};

async function placeholder({ steps }: Fixture, id: string) {
  const cli = cliRuntime();
  try {
    const [stub, resend] = split(steps, upsertOf(id));
    cli.replay(stub);
    assert.equal(
      (await cli.chat(jids.anaLid))?.latestIncoming?.available,
      false,
    );
    cli.replay(resend);
    assert.deepEqual(text(await cli.messages(jids.anaLid)), {
      [id]: 'Reenviada pelo telefone',
    });
    // Readable again: the guarded mutations accept it as the latest incoming.
    assert.deepEqual((await cli.chat(jids.anaLid))?.latestIncoming, {
      id,
      timestamp: T0,
      available: true,
    });
  } finally {
    await cli.close();
  }
}

for (const found of fixtures)
  test(`CLI ingests SDK shape: ${found.name}`, async () => {
    const check = ingestion[found.name];
    assert.ok(check, `No CLI ingestion check for ${found.name}`);
    await check(found);
  });
