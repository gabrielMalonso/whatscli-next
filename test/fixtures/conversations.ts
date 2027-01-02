/**
 * Answers of a connected runtime about a few fictional chats. With `responseFixtures`, they are
 * what `apps/desktop/scripts/cli-shapes.mjs` reads the shape of the CLI's responses from. The
 * rows of messages come from the CLI's own projection, so a change there changes the shape.
 * A field that is not in every example is optional in the shape: a client must do without it.
 */
import type { WAMessage } from 'baileys';
import { messageOutput } from '../../src/output.js';
import type { Joined, RequestRecord } from '../../src/store-types.js';
import { liveResponse } from './responses.js';

const person = '12025550111@s.whatsapp.net';
const group = '120363000000000011@g.us';
const noticeOnly = '123450013@lid';
const at = 1700000000;
/** One person: old messages under the phone number, new ones under the LID. */
const pairPn = '12025550112@s.whatsapp.net';
const pairLid = '123450012@lid';
const joined: Joined = { jid: pairLid, jids: [pairLid, pairPn] };

const row = (
  remoteJid: string,
  id: string,
  content: Partial<WAMessage>,
  state?: Parameters<typeof messageOutput>[1],
) =>
  messageOutput(
    {
      key: { remoteJid, id, fromMe: false },
      messageTimestamp: at,
      ...content,
    } as WAMessage,
    state,
  );
const own = (remoteJid: string, id: string) => ({
  key: { remoteJid, id, fromMe: true },
  status: 3,
});
const reaction = (fromMe: boolean, sender: string | null) => ({
  emoji: '👍',
  fromMe,
  sender,
  timestamp: at,
});

const conversations = {
  [person]: [
    row(person, 'text', { message: { conversation: 'Ótimo, obrigada!' } }),
    row(
      person,
      'edited',
      { message: { conversation: 'De manhã seria melhor' } },
      { edited: true, reactions: [reaction(true, null)] },
    ),
    row(person, 'forwarded', {
      message: {
        extendedTextMessage: {
          text: 'Consegui medir a parede',
          contextInfo: { isForwarded: true, forwardingScore: 1 },
        },
      },
    }),
    row(person, 'photo', {
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          fileLength: 284000,
          caption: 'Tem *2,40 m* de ponta a ponta',
        },
      },
    }),
    row(person, 'answer', {
      ...own(person, 'answer'),
      message: {
        extendedTextMessage: {
          text: 'Obrigado pela foto!',
          contextInfo: {
            stanzaId: 'photo',
            participant: person,
            quotedMessage: { conversation: 'Tem *2,40 m* de ponta a ponta' },
          },
        },
      },
    }),
    row(person, 'document', {
      ...own(person, 'document'),
      message: {
        documentMessage: {
          mimetype: 'application/pdf',
          fileName: 'pedido.pdf',
          fileLength: 91000,
        },
      },
    }),
  ],
  [group]: [
    row(group, 'group-reaction', {
      key: {
        remoteJid: group,
        id: 'group-reaction',
        fromMe: false,
        participant: person,
      },
      message: { reactionMessage: { text: '👍' } },
    }),
    row(
      group,
      'group-own',
      {
        ...own(group, 'group-own'),
        message: { conversation: 'Rota de hoje: Centro.' },
      },
      {
        receipts: { delivered: 2, read: 1 },
        reactions: [reaction(false, person)],
      },
    ),
  ],
  [pairLid]: [
    row(pairLid, 'new-half', { message: { conversation: 'Pode ser assim?' } }),
    row(pairPn, 'old-half', { message: { conversation: 'Fazem mesa?' } }),
  ],
  // History sync leaves chats that hold only the encryption notice.
  [noticeOnly]: [row(noticeOnly, 'notice', { messageStubType: 39 })],
};

/** The fields that `chat` and `chats` share. */
const chat = (jid: string, fields: object = {}) => ({
  jid,
  name: null,
  unread: false,
  unreadCount: 0,
  archived: false,
  pending: {},
  latestIncoming: { id: 'text', timestamp: at, available: true },
  activity: { timestamp: at },
  ...fields,
});
const personChat = chat(person);
const pairChat = chat(pairLid, { joined, unread: true, unreadCount: null });
const last = (id: string) => ({
  id,
  fromMe: false,
  contentType: 'conversation',
});
const chats = [
  {
    ...personChat,
    lastMessage: last('text'),
    contact: {
      phone: '+12025550111',
      mapping: 'unknown',
      labels: [{ field: 'name', value: 'Example person', jid: person }],
    },
  },
  {
    ...chat(group, { name: 'Example group', latestIncoming: null }),
    lastMessage: last('group-own'),
    contact: null,
  },
  {
    ...pairChat,
    lastMessage: last('new-half'),
    contact: { phone: '+12025550112', mapping: 'known', labels: [] },
  },
  {
    ...chat(noticeOnly, { latestIncoming: null }),
    lastMessage: null,
    contact: { phone: null, mapping: 'unknown', labels: [] },
  },
];

const marked: RequestRecord = {
  key: 'example-read-001',
  operation: { kind: 'mark-read', jid: person, value: true },
  messageId: null,
  attempt: 'sdk-returned',
  acceptance: 'server-ack',
  delivery: 'unknown',
  read: 'unknown',
  errorObserved: false,
  appStateResponse: {
    collection: 'regular_low',
    version: 7,
    serverVersion: 7,
    receivedAt: at * 1000,
    status: 'version-matched',
  },
};

/** Each command with one of its responses. */
export const conversationResponses: [
  action: string,
  response: Record<string, unknown>,
][] = [
  ['chats', liveResponse(chats)],
  ['chat', liveResponse(personChat)],
  ['chat', liveResponse(pairChat)],
  ['chat', liveResponse(null)],
  [
    'contact',
    liveResponse({
      mapping: { status: 'unknown' },
      contacts: [
        { jid: pairLid, metadata: { name: { value: 'Example person' } } },
      ],
    }),
  ],
  ['request', liveResponse(marked)],
  [
    'events',
    liveResponse([
      { sequence: 2, at: at * 1000, kind: 'connection', data: {} },
    ]),
  ],
  [
    'events',
    liveResponse([
      {
        sequence: 1,
        at: at * 1000,
        data: { key: marked.key, messageId: null },
      },
    ]),
  ],
  ...Object.entries(conversations).map(
    ([jid, rows]): [string, Record<string, unknown>] => [
      'messages',
      { ...liveResponse(rows), ...(jid === pairLid ? { joined } : {}) },
    ],
  ),
];
