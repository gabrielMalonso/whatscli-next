import { deflateSync } from 'node:zlib';
import {
  aesEncryptGCM,
  cleanMessage,
  chatModificationToAppPatch,
  encodeWAMessage,
  encodeSyncdPatch,
  getAllBinaryNodeChildren,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  hmacSign,
  newLTHashState,
  proto,
  unpadRandomMax16,
} from 'baileys';
import type { BinaryNode, LTHashState, WAPatchCreate } from 'baileys';
import {
  ANA,
  Device,
  GROUP,
  ME,
  T0,
  jids,
  offlineSdk,
  stanza,
} from './harness.js';
import type { Captured, Sdk } from './harness.js';
import { reactionKey } from '../../src/reaction.js';
import { peerRecipientAttributes } from '../../src/send-route.js';
import type { SendRoute } from '../../src/send-route.js';

/**
 * Each fixture is produced by the pinned SDK from fictional input: a stanza
 * the test plays as the server or another device, decrypted and processed by
 * the SDK's own socket. `steps` are the SDK events the CLI runtime receives,
 * in order, as the live objects the SDK emitted.
 */
export type Fixture = {
  name: string;
  /** What the input models, and what part of it is not produced by the SDK. */
  input: string;
  steps: Captured[];
  /** SDK-generated random values (message/request IDs) and their stable labels. */
  volatile: Map<string, string>;
  /** Values returned by an SDK call (sendMessage) the CLI reads. */
  returned?: Record<string, unknown>;
};

/**
 * The range `mark-read` cites in WhatsApp Web's shape: the newest incoming
 * message and a later own reply. The SDK gets it as input here, and the test
 * expects the CLI to build the same one.
 */
export const MARK_READ_RANGE = {
  lastMessageTimestamp: T0 - 10,
  messages: [
    {
      key: { remoteJid: jids.anaLid, fromMe: false, id: 'FICTIONAL-LAST' },
      timestamp: T0 - 10,
    },
    {
      key: { remoteJid: jids.anaLid, fromMe: true, id: 'FICTIONAL-REPLY' },
      timestamp: T0 - 5,
    },
  ],
};

const ARCHIVE_RANGE = {
  lastMessageTimestamp: T0 - 10,
  messages: MARK_READ_RANGE.messages.slice(0, 1),
};

const MESSAGE_EDIT = proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;

/** The route the CLI pins for Ana's PN when the server proves her LID. */
const PROVEN_ROUTE: SendRoute = {
  status: 'proven',
  jid: jids.anaLid,
  source: 'baileys.executeUSyncQuery/lid',
  observedAt: T0 * 1000,
  limit: 'server-association-at-query-time',
};

/** A relayed stanza's attributes and the devices its <participants> address, without ciphertext. */
const stanzaOutline = (node: BinaryNode) => {
  const participants = getBinaryNodeChild(node, 'participants');
  return {
    attrs: { ...node.attrs },
    participants: participants
      ? getAllBinaryNodeChildren(participants).map((to) => to.attrs.jid)
      : [],
  };
};

/** A fixed message secret, as WhatsApp clients attach one to each message. */
const SECRET = Buffer.alloc(32, 7);
const withSecret = (message: proto.IMessage): proto.IMessage => ({
  ...message,
  messageContextInfo: { messageSecret: SECRET },
});

/** Attributes of a LID-addressed 1:1 stanza from Ana. */
const fromAna = (id: string, extra: Record<string, string> = {}) => ({
  id,
  from: jids.anaLid,
  sender_pn: jids.anaPn,
  addressing_mode: 'lid',
  notify: 'Ana Fictícia',
  ...extra,
});

type Scenario = {
  name: string;
  input: string;
  run: (sdk: Sdk) => Promise<Record<string, unknown> | void>;
};

/** Ana's message to the account, establishing her Signal session. */
async function anaWrites(sdk: Sdk, id: string, message: proto.IMessage) {
  const ana = await sdk.device(jids.meDeviceLid);
  await sdk.receive(
    await stanza(ana, jids.meDeviceLid, fromAna(id), withSecret(message)),
  );
  return ana;
}

/**
 * Ana's group text as a LID participant with participant_pn: a pkmsg
 * carrying her sender key, then the skmsg.
 */
async function anaWritesToGroup(
  sdk: Sdk,
  ana: Device,
  id: string,
  message: proto.IMessage,
) {
  const { ciphertext, senderKeyDistributionMessage } =
    await ana.signal.encryptGroupMessage({
      group: GROUP,
      meId: jids.anaLid,
      data: encodeWAMessage(withSecret(message)),
    });
  const distribution = await ana.encrypt(jids.meDeviceLid, {
    senderKeyDistributionMessage: {
      groupId: GROUP,
      axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage,
    },
  });
  await sdk.receive({
    tag: 'message',
    attrs: {
      id,
      from: GROUP,
      participant: jids.anaLid,
      participant_pn: jids.anaPn,
      addressing_mode: 'lid',
      notify: 'Ana Fictícia',
      t: String(T0),
      type: 'text',
    },
    content: [
      {
        tag: 'enc',
        attrs: { v: '2', type: distribution.type },
        content: distribution.ciphertext,
      },
      { tag: 'enc', attrs: { v: '2', type: 'skmsg' }, content: ciphertext },
    ],
  });
}

/**
 * WhatsApp's MESSAGE_EDIT encryption, written independently of the SDK's
 * `messageSecretCrypto` so that it also checks the key derivation.
 */
function encryptEdit(
  original: proto.IMessageKey & { id: string },
  author: string,
  edited: proto.IMessage,
): proto.Message.ISecretEncryptedMessage {
  const info = Buffer.concat([
    Buffer.from(original.id),
    Buffer.from(author),
    Buffer.from(author),
    Buffer.from('Message Edit'),
    new Uint8Array([1]),
  ]);
  const key = hmacSign(info, hmacSign(SECRET, new Uint8Array(32), 'sha256'));
  const encIv = Buffer.alloc(12, 3);
  const payload = proto.Message.encode({
    protocolMessage: {
      type: MESSAGE_EDIT,
      key: original,
      editedMessage: edited,
      timestampMs: (T0 + 60) * 1000,
    },
  }).finish();
  return {
    targetMessageKey: original,
    encPayload: aesEncryptGCM(payload, key, encIv, new Uint8Array(0)),
    encIv,
    secretEncType:
      proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT,
  };
}

const scenarios: Scenario[] = [
  {
    name: 'inbound-lid-text',
    input:
      'A LID-addressed 1:1 text from Ana with her PN in sender_pn, Signal-encrypted (pkmsg) by a fictional device.',
    run: async (sdk) => {
      await anaWrites(sdk, 'FICTIONAL-LID-TEXT', { conversation: 'Olá' });
    },
  },
  {
    name: 'inbound-pn-text',
    input:
      'A PN-addressed 1:1 text from Ana with her LID in sender_lid; the SDK decrypts it on the mapped LID session.',
    run: async (sdk) => {
      const ana = await sdk.device(jids.meDevicePn);
      await sdk.receive(
        await stanza(
          ana,
          jids.meDevicePn,
          {
            id: 'FICTIONAL-PN-TEXT',
            from: jids.anaPn,
            sender_lid: jids.anaLid,
            addressing_mode: 'pn',
            notify: 'Ana Fictícia',
          },
          withSecret({ conversation: 'Oi pelo número' }),
        ),
      );
    },
  },
  {
    name: 'inbound-group-lid-participant',
    input:
      'A group text from Ana as a LID participant with participant_pn: a pkmsg carrying her sender key, then the skmsg.',
    run: async (sdk) => {
      await anaWritesToGroup(
        sdk,
        await sdk.device(jids.meDeviceLid),
        'FICTIONAL-GROUP-TEXT',
        { conversation: 'Oi, grupo' },
      );
    },
  },
  {
    name: 'plain-edit',
    input:
      'Ana writes, then edits it with a plain (unencrypted) MESSAGE_EDIT protocol message, as the SDK itself sends edits.',
    run: async (sdk) => {
      const id = 'FICTIONAL-EDIT-PLAIN';
      const ana = await anaWrites(sdk, id, { conversation: 'Olá' });
      await sdk.receive(
        await stanza(
          ana,
          jids.meDeviceLid,
          fromAna('FICTIONAL-EDIT-PLAIN-ENVELOPE', { edit: '1' }),
          {
            protocolMessage: {
              type: MESSAGE_EDIT,
              key: { remoteJid: jids.meLid, fromMe: true, id },
              editedMessage: { conversation: 'Olá, editado' },
              timestampMs: (T0 + 60) * 1000,
            },
          },
        ),
      );
    },
  },
  {
    name: 'encrypted-edit',
    input:
      'Ana writes, then edits it with a secretEncryptedMessage MESSAGE_EDIT as WhatsApp phones send it; the envelope is encrypted by the test (the SDK has no edit encryptor), everything after delivery is the SDK.',
    run: async (sdk) => {
      const id = 'FICTIONAL-EDIT-ENCRYPTED';
      const ana = await anaWrites(sdk, id, { conversation: 'Olá' });
      await sdk.receive(
        await stanza(
          ana,
          jids.meDeviceLid,
          fromAna('FICTIONAL-EDIT-ENCRYPTED-ENVELOPE', { edit: '1' }),
          {
            secretEncryptedMessage: encryptEdit(
              { remoteJid: jids.meLid, fromMe: true, id },
              jids.anaLid,
              { conversation: 'Olá, editado em segredo' },
            ),
          },
        ),
      );
    },
  },
  {
    name: 'revoke',
    input: 'Ana writes, then deletes it for everyone (REVOKE, edit="7").',
    run: async (sdk) => {
      const id = 'FICTIONAL-REVOKED';
      const ana = await anaWrites(sdk, id, { conversation: 'Ops' });
      await sdk.receive(
        await stanza(
          ana,
          jids.meDeviceLid,
          fromAna('FICTIONAL-REVOKE-ENVELOPE', { edit: '7' }),
          {
            protocolMessage: {
              type: proto.Message.ProtocolMessage.Type.REVOKE,
              key: { remoteJid: jids.meLid, fromMe: true, id },
            },
          },
        ),
      );
    },
  },
  {
    name: 'reaction',
    input:
      "Ana reacts to her own message and to one of the account's, with keys from her perspective.",
    run: async (sdk) => {
      const id = 'FICTIONAL-REACTED';
      const ana = await anaWrites(sdk, id, { conversation: 'Bom dia' });
      for (const [envelope, key] of [
        ['FICTIONAL-REACTION-OWN', { remoteJid: jids.meLid, fromMe: true, id }],
        [
          'FICTIONAL-REACTION-THEIRS',
          {
            remoteJid: jids.meLid,
            fromMe: false,
            id: 'FICTIONAL-ACCOUNT-SENT',
          },
        ],
      ] as const)
        await sdk.receive(
          await stanza(
            ana,
            jids.meDeviceLid,
            fromAna(envelope, { type: 'reaction' }),
            {
              reactionMessage: {
                key,
                text: '👍',
                senderTimestampMs: (T0 + 30) * 1000,
              },
            },
          ),
        );
    },
  },
  {
    name: 'ciphertext-then-retry',
    input:
      "The account loses Ana's session, so her next pkmsg (whose one-time prekey was already used) fails in libsignal; the SDK must send her a retry receipt (and ask the account's phone), then she resends it with count=1 on a session built from a fresh prekey.",
    run: async (sdk) => {
      const ana = await anaWrites(sdk, 'FICTIONAL-BEFORE-LOSS', {
        conversation: 'Primeira',
      });
      for (const id of Object.keys(sdk.store.session ?? {}))
        await sdk.keys.set({ session: { [id]: null } });
      // The SDK also asks the account's phone for the message; it needs a session.
      await placeholderPhone(sdk);
      const id = 'FICTIONAL-UNDECRYPTABLE';
      const text = withSecret({ conversation: 'Recuperada' });
      await sdk.receive(await stanza(ana, jids.meDeviceLid, fromAna(id), text));
      if (
        !sdk.sent.some(
          (node) =>
            node.tag === 'receipt' &&
            node.attrs.type === 'retry' &&
            node.attrs.id === id,
        )
      )
        throw new Error('The SDK sent no retry receipt');
      await ana.connect(jids.meDeviceLid, await sdk.bundle());
      await sdk.receive(
        await stanza(ana, jids.meDeviceLid, fromAna(id), text, { count: 1 }),
      );
    },
  },
  {
    name: 'placeholder-resend',
    input:
      "A stanza from Ana with no <enc> (NO_MESSAGE_FOUND): the SDK stores a CIPHERTEXT placeholder and asks the account's phone, which answers with the message as webMessageInfoBytes while the request is still cached.",
    run: async (sdk) => {
      const phone = await placeholderPhone(sdk);
      const id = 'FICTIONAL-PLACEHOLDER';
      await sdk.receive({
        tag: 'message',
        attrs: { ...fromAna(id), t: String(T0), type: 'text' },
        content: [],
      });
      await sdk.tick(2000);
      await phoneAnswers(sdk, phone, id, 'FICTIONAL-PDO-RESPONSE');
    },
  },
  {
    name: 'placeholder-resend-late',
    input:
      'As placeholder-resend, but the phone answers after the SDK dropped the cached request (8 s): the SDK emits the decoded WebMessageInfo itself.',
    run: async (sdk) => {
      const phone = await placeholderPhone(sdk);
      const id = 'FICTIONAL-PLACEHOLDER-LATE';
      await sdk.receive({
        tag: 'message',
        attrs: { ...fromAna(id), t: String(T0), type: 'text' },
        content: [],
      });
      await sdk.tick(2000);
      await sdk.tick(8000);
      await phoneAnswers(sdk, phone, id, 'FICTIONAL-PDO-RESPONSE-LATE');
    },
  },
  {
    name: 'view-once-unavailable',
    input:
      'A stanza from Ana with only <unavailable type="view_once"/>: a message to be seen once, whose content goes to the phone alone.',
    run: async (sdk) => {
      await sdk.receive({
        tag: 'message',
        attrs: { ...fromAna('FICTIONAL-ONCE'), t: String(T0), type: 'media' },
        content: [{ tag: 'unavailable', attrs: { type: 'view_once' } }],
      });
    },
  },
  {
    name: 'sticker-reupload',
    input:
      "The CLI's request for a sticker of the favorites, through the SDK's own relay: the account's phone decrypts it (`request`) and answers with a new link. The answer is modeled after the protobuf of WhatsApp; no real phone was seen giving one.",
    run: async (sdk) => {
      const phone = await placeholderPhone(sdk);
      const { UPLOAD_STICKER } = proto.Message.PeerDataOperationRequestType;
      const id = await sdk.run(() =>
        sdk.sock.sendPeerDataOperationMessage({
          peerDataOperationRequestType: UPLOAD_STICKER,
          requestStickerReupload: [
            { fileSha256: Buffer.alloc(32, 3).toString('base64') },
          ],
        }),
      );
      const relayed = sdk.sent.find(({ attrs }) => attrs.id === id);
      const enc = relayed && getBinaryNodeChild(relayed, 'enc');
      if (!enc) throw new Error('The SDK relayed no request to the phone');
      const request = proto.Message.decode(
        unpadRandomMax16(
          await phone.signal.decryptMessage({
            jid: jids.meDevicePn,
            type: enc.attrs.type as 'pkmsg' | 'msg',
            ciphertext: enc.content as Uint8Array,
          }),
        ),
      );
      await sdk.receive(
        await stanza(
          phone,
          jids.meDevicePn,
          {
            id: 'FICTIONAL-STICKER-ANSWER',
            from: jids.phonePn,
            category: 'peer',
            type: 'text',
          },
          {
            protocolMessage: {
              type: proto.Message.ProtocolMessage.Type
                .PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
              peerDataOperationRequestResponseMessage: {
                peerDataOperationRequestType: UPLOAD_STICKER,
                stanzaId: id,
                peerDataOperationResult: [
                  {
                    mediaUploadResult:
                      proto.MediaRetryNotification.ResultType.SUCCESS,
                    stickerMessage: {
                      directPath: '/fictional-sticker',
                      mediaKey: Buffer.alloc(32, 5),
                      fileSha256: Buffer.alloc(32, 3),
                      mimetype: 'image/webp',
                    },
                  },
                ],
              },
            },
          },
        ),
      );
      return {
        attrs: { ...relayed.attrs },
        request: request.protocolMessage?.peerDataOperationRequestMessage,
      };
    },
  },
  {
    name: 'history-sync',
    input:
      "The account's phone sends an INITIAL_BOOTSTRAP history sync with an inline payload: a LID chat with pnJid (incoming text and an own message with a read receipt) and an archived PN chat with lidJid.",
    run: async (sdk) => {
      const phone = await sdk.device(jids.meDevicePn);
      const bob = {
        pn: '12025550102@s.whatsapp.net',
        lid: '200000000000102@lid',
      };
      const history = proto.HistorySync.encode({
        syncType: proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP,
        progress: 100,
        chunkOrder: 1,
        conversations: [
          {
            id: jids.anaLid,
            pnJid: jids.anaPn,
            unreadCount: 1,
            conversationTimestamp: T0 - 60,
            messages: [
              {
                msgOrderId: 2,
                message: {
                  key: {
                    remoteJid: jids.anaLid,
                    fromMe: false,
                    id: 'FICTIONAL-HISTORY-IN',
                  },
                  messageTimestamp: T0 - 60,
                  pushName: 'Ana Fictícia',
                  message: withSecret({ conversation: 'Do histórico' }),
                },
              },
              {
                msgOrderId: 1,
                message: {
                  key: {
                    remoteJid: jids.anaLid,
                    fromMe: true,
                    id: 'FICTIONAL-HISTORY-OUT',
                  },
                  messageTimestamp: T0 - 120,
                  status: proto.WebMessageInfo.Status.READ,
                  message: withSecret({ conversation: 'Enviada antes' }),
                  userReceipt: [
                    {
                      userJid: jids.anaLid,
                      readTimestamp: T0 - 90,
                      receiptTimestamp: T0 - 100,
                    },
                  ],
                },
              },
            ],
          },
          {
            id: bob.pn,
            lidJid: bob.lid,
            archived: true,
            unreadCount: 0,
            conversationTimestamp: T0 - 3600,
            messages: [
              {
                msgOrderId: 3,
                message: {
                  key: {
                    remoteJid: bob.pn,
                    fromMe: false,
                    id: 'FICTIONAL-HISTORY-ARCHIVED',
                  },
                  messageTimestamp: T0 - 3600,
                  message: withSecret({ conversation: 'Arquivada' }),
                },
              },
            ],
          },
        ],
        phoneNumberToLidMappings: [{ pnJid: jids.anaPn, lidJid: jids.anaLid }],
      }).finish();
      await sdk.receive(
        await stanza(
          phone,
          jids.meDevicePn,
          {
            id: 'FICTIONAL-HISTORY-NOTIFICATION',
            from: jids.phonePn,
            category: 'peer',
            type: 'text',
          },
          {
            protocolMessage: {
              type: proto.Message.ProtocolMessage.Type
                .HISTORY_SYNC_NOTIFICATION,
              historySyncNotification: {
                syncType: proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP,
                chunkOrder: 1,
                progress: 100,
                initialHistBootstrapInlinePayload: deflateSync(history),
              },
            },
          },
        ),
      );
    },
  },
  {
    name: 'app-state-sync',
    input:
      'Another device of the account archives, marks read and unarchives the Ana LID chat, then records its PN (pnForLidChatAction); each arrives as a server_sync notification and an encrypted app-state patch the SDK fetches, decrypts and decodes.',
    run: async (sdk) => {
      const server = await appStateServer(sdk);
      const patches: WAPatchCreate[] = [
        chatModificationToAppPatch(
          { archive: true, lastMessages: ARCHIVE_RANGE },
          jids.anaLid,
        ),
        chatModificationToAppPatch(
          { markRead: true, lastMessages: ARCHIVE_RANGE },
          jids.anaLid,
        ),
        chatModificationToAppPatch(
          { archive: false, lastMessages: ARCHIVE_RANGE },
          jids.anaLid,
        ),
        {
          // Modeled: the SDK has no encoder for this action.
          type: 'regular_low',
          index: ['pnForLidChat', jids.anaLid],
          syncAction: { pnForLidChatAction: { pnJid: jids.anaPn } },
          apiVersion: 1,
          operation: proto.SyncdMutation.SyncdOperation.SET,
        },
      ];
      for (const [n, patch] of patches.entries()) {
        const version = await server.otherDevice(patch);
        await sdk.receive({
          tag: 'notification',
          attrs: {
            from: 's.whatsapp.net',
            type: 'server_sync',
            id: `FICTIONAL-SERVER-SYNC-${n + 1}`,
            t: String(T0),
          },
          content: [
            {
              tag: 'collection',
              attrs: { name: patch.type, version: String(version) },
            },
          ],
        });
      }
    },
  },
  {
    name: 'app-state-local-echo',
    input:
      "The CLI's own archive (the newest second) and mark-read (WhatsApp Web's shape: the newest incoming message and a later own reply), each with a ready message range, in one request through appPatches; the SDK hands the CLI each patch with the raw reply (onAppState), and the fake server accepts the request at the next version.",
    run: async (sdk) => {
      await appStateServer(sdk);
      await sdk.run(() =>
        sdk.sock.appPatches([
          chatModificationToAppPatch(
            { archive: true, lastMessages: ARCHIVE_RANGE },
            jids.anaLid,
          ),
          chatModificationToAppPatch(
            { markRead: true, lastMessages: MARK_READ_RANGE },
            jids.anaLid,
          ),
        ]),
      );
    },
  },
  {
    name: 'send-receipts',
    input:
      "The account sends a text to Ana's LID (the CLI's proven route from Ana's PN, with the CLI's peer_recipient_pn) through the SDK's own relay: the fake server answers the device and prekey queries with fictional devices (Ana's phone, the account's phone), then acks the stanza, and Ana's phone sends delivery and read receipts. `stanza` is the relayed <message>: its attributes and the devices its <participants> address, without ciphertext.",
    run: async (sdk) => {
      const ana = new Device();
      const phone = new Device();
      keyServer(sdk, {
        [ANA.lid]: { devices: [0], device: ana },
        [ME.lid]: { devices: [0, ME.device], device: phone },
      });
      const id = 'FICTIONAL-OWN-SEND';
      const sent = await sdk.run(() =>
        sdk.sock.sendMessage(
          jids.anaLid,
          { text: 'Olá, Ana' },
          {
            messageId: id,
            ...peerRecipientAttributes(jids.anaPn, PROVEN_ROUTE),
          },
        ),
      );
      const relayed = sdk.sent.find(
        (node) => node.tag === 'message' && node.attrs.id === id,
      );
      if (!relayed) throw new Error('The SDK relayed no message stanza');
      const t = String(T0 + 5);
      for (const node of [
        { tag: 'ack', attrs: { class: 'message', id, from: jids.anaLid, t } },
        { tag: 'receipt', attrs: { id, from: jids.anaLid, t } },
        { tag: 'receipt', attrs: { id, from: jids.anaLid, type: 'read', t } },
      ])
        await sdk.receive(node);
      return { sendMessage: sent, stanza: stanzaOutline(relayed) };
    },
  },
  {
    name: 'own-reaction',
    input:
      "The account reacts through the SDK to Ana's message and to its own in the LID 1:1, removes a reaction, reacts in a group to Ana's message and to its own, and, as the CLI never does, names a message of the PN chat in a send to the LID. Ana's phone decrypts each stanza. `received` is the key after the SDK's own cleanMessage on her side: the message her device looks for. `ownPhone` is the copy for the account's phone. The group's metadata answer is modeled.",
    run: async (sdk) => {
      const ana = new Device();
      const phone = new Device();
      keyServer(sdk, {
        [ANA.lid]: { devices: [0], device: ana },
        [ME.lid]: { devices: [0, ME.device], device: phone },
      });
      sdk.respond((node) =>
        node.attrs.xmlns === 'w:g2'
          ? {
              tag: 'iq',
              attrs: { id: node.attrs.id!, type: 'result', from: GROUP },
              content: [
                {
                  tag: 'group',
                  attrs: {
                    id: GROUP.split('@')[0]!,
                    addressing_mode: 'lid',
                    subject: 'Grupo Fictício',
                  },
                  content: [jids.anaLid, jids.meLid].map((jid) => ({
                    tag: 'participant',
                    attrs: { jid },
                  })),
                },
              ],
            }
          : undefined,
      );
      const open = async (
        device: Device,
        address: string,
        relayed: BinaryNode,
      ) => {
        const participants = getBinaryNodeChild(relayed, 'participants');
        const node =
          participants &&
          getAllBinaryNodeChildren(participants).find(
            (to) => to.attrs.jid === address,
          );
        const enc = node && getBinaryNodeChild(node, 'enc');
        if (!enc) return;
        const padded = await device.signal.decryptMessage({
          jid: jids.meDeviceLid,
          type: enc.attrs.type as 'pkmsg' | 'msg',
          ciphertext: enc.content as Uint8Array,
        });
        return proto.Message.decode(unpadRandomMax16(padded));
      };
      const sent: Record<string, unknown> = {};
      for (const [name, jid, target, text] of [
        ['theirs', jids.anaLid, { jid: jids.anaLid, fromMe: false }, '👍'],
        ['mine', jids.anaLid, { jid: jids.anaLid, fromMe: true }, '👍'],
        ['removal', jids.anaLid, { jid: jids.anaLid, fromMe: false }, ''],
        [
          'group-theirs',
          GROUP,
          { jid: GROUP, fromMe: false, participant: jids.anaLid },
          '👍',
        ],
        ['group-mine', GROUP, { jid: GROUP, fromMe: true }, '👍'],
        ['pn-chat', jids.anaLid, { jid: jids.anaPn, fromMe: false }, '👍'],
      ] as const) {
        const id = `FICTIONAL-REACT-${name}`;
        const isGroup = jid === GROUP;
        const returned = await sdk.run(() =>
          sdk.sock.sendMessage(
            jid,
            {
              react: {
                text,
                key: reactionKey({
                  participant: null,
                  ...target,
                  id: `FICTIONAL-TARGET-${name}`,
                }),
                senderTimestampMs: (T0 + 30) * 1000,
              },
            },
            { messageId: id },
          ),
        );
        const relayed = sdk.sent.find(
          (node) => node.tag === 'message' && node.attrs.id === id,
        );
        if (!relayed) throw new Error(`The SDK relayed no ${name} stanza`);
        let message = await open(ana, jids.anaLid, relayed);
        const copy = await open(phone, jids.meLid, relayed);
        if (isGroup) {
          const distribution = message?.senderKeyDistributionMessage;
          if (distribution)
            await ana.signal.processSenderKeyDistributionMessage({
              item: distribution,
              authorJid: jids.meDeviceLid,
            });
          const skmsg = getBinaryNodeChildren(relayed, 'enc')[0]!;
          const padded = await ana.signal.decryptGroupMessage({
            group: GROUP,
            authorJid: jids.meDeviceLid,
            msg: skmsg.content as Uint8Array,
          });
          message = proto.Message.decode(unpadRandomMax16(padded));
        }
        if (!message) throw new Error(`Ana got no ${name} message`);
        // Ana's side of the envelope, as her SDK would decode the stanza.
        const received = {
          key: {
            remoteJid: isGroup ? GROUP : jids.meLid,
            fromMe: false,
            id,
            ...(isGroup ? { participant: jids.meLid } : {}),
          },
          message,
        };
        cleanMessage(received, jids.anaPn, jids.anaLid);
        const reaction = received.message.reactionMessage!;
        const own = copy?.deviceSentMessage;
        sent[name] = {
          ...(name.endsWith('theirs') ? { returned } : {}),
          type: relayed.attrs.type,
          received: { text: reaction.text, key: { ...reaction.key } },
          ...(own
            ? {
                ownPhone: {
                  destinationJid: own.destinationJid,
                  key: { ...own.message!.reactionMessage!.key },
                },
              }
            : {}),
        };
      }
      return sent;
    },
  },
  {
    name: 'own-device-read',
    input:
      "Ana writes to the account in a LID 1:1 and in a group; the account's phone reads both and sends read-self receipts: in the 1:1 from the account's LID with Ana as recipient, in the group from the group with the account's LID as participant and Ana as recipient.",
    run: async (sdk) => {
      const ana = await anaWrites(sdk, 'FICTIONAL-READ-DIRECT', {
        conversation: 'Olá',
      });
      await anaWritesToGroup(sdk, ana, 'FICTIONAL-READ-GROUP', {
        conversation: 'Oi, grupo',
      });
      const t = String(T0 + 5);
      for (const node of [
        {
          tag: 'receipt',
          attrs: {
            id: 'FICTIONAL-READ-DIRECT',
            from: jids.meLid,
            recipient: jids.anaLid,
            type: 'read-self',
            t,
          },
        },
        {
          tag: 'receipt',
          attrs: {
            id: 'FICTIONAL-READ-GROUP',
            from: GROUP,
            participant: jids.meLid,
            recipient: jids.anaLid,
            type: 'read-self',
            t,
          },
        },
      ])
        await sdk.receive(node);
    },
  },
];

/** The server's answers to device (usync) and prekey (encrypt) queries. */
export function keyServer(
  sdk: Sdk,
  users: Record<string, { devices: number[]; device: Device }>,
) {
  const result = (node: BinaryNode, content: BinaryNode[]): BinaryNode => ({
    tag: 'iq',
    attrs: { id: node.attrs.id!, type: 'result', from: 's.whatsapp.net' },
    content,
  });
  const bytes = (value: number, length: number) => {
    const buffer = Buffer.alloc(length);
    buffer.writeUIntBE(value, 0, length);
    return buffer;
  };
  sdk.respond(async (node) => {
    if (node.tag !== 'iq') return;
    const usync = getBinaryNodeChild(node, 'usync');
    if (usync) {
      const listed = getBinaryNodeChildren(
        getBinaryNodeChild(usync, 'list'),
        'user',
      ).map((user) => user.attrs.jid!);
      return result(node, [
        {
          tag: 'usync',
          attrs: {},
          content: [
            {
              tag: 'list',
              attrs: {},
              content: listed.map((jid) => ({
                tag: 'user',
                attrs: { jid },
                content: [
                  {
                    tag: 'devices',
                    attrs: {},
                    content: [
                      {
                        tag: 'device-list',
                        attrs: {},
                        content: (
                          users[jid.split('@')[0]!]?.devices ?? [0]
                        ).map((id) => ({
                          tag: 'device',
                          attrs: { id: String(id) },
                        })),
                      },
                    ],
                  },
                ],
              })),
            },
          ],
        },
      ]);
    }
    if (node.attrs.xmlns !== 'encrypt' || node.attrs.type !== 'get') return;
    const requested = getBinaryNodeChildren(
      getBinaryNodeChild(node, 'key'),
      'user',
    ).map((user) => user.attrs.jid!);
    const list: BinaryNode[] = [];
    for (const jid of requested) {
      const user = users[jid.split(/[:@]/)[0]!];
      if (!user) continue;
      const bundle = await user.device.bundle();
      const signed = bundle.signedPreKey;
      list.push({
        tag: 'user',
        attrs: { jid },
        content: [
          {
            tag: 'registration',
            attrs: {},
            content: bytes(bundle.registrationId, 4),
          },
          { tag: 'type', attrs: {}, content: Buffer.from([5]) },
          {
            tag: 'identity',
            attrs: {},
            content: Buffer.from(bundle.identityKey).subarray(1),
          },
          {
            tag: 'skey',
            attrs: {},
            content: [
              { tag: 'id', attrs: {}, content: bytes(signed.keyId, 3) },
              {
                tag: 'value',
                attrs: {},
                content: Buffer.from(signed.publicKey).subarray(1),
              },
              {
                tag: 'signature',
                attrs: {},
                content: Buffer.from(signed.signature),
              },
            ],
          },
          {
            tag: 'key',
            attrs: {},
            content: [
              { tag: 'id', attrs: {}, content: bytes(bundle.preKey!.keyId, 3) },
              {
                tag: 'value',
                attrs: {},
                content: Buffer.from(bundle.preKey!.publicKey).subarray(1),
              },
            ],
          },
        ],
      });
    }
    return result(node, [{ tag: 'list', attrs: {}, content: list }]);
  });
}

/**
 * Plays the server's app-state collections: patches from another device of
 * the account are encrypted with a fictional app-state key the account holds.
 */
export async function appStateServer(sdk: Sdk) {
  const keyId = Buffer.from('FICTIONAL-APP-STATE-KEY').toString('base64');
  const keyData = proto.Message.AppStateSyncKeyData.fromObject({
    keyData: Buffer.alloc(32, 9),
    timestamp: T0,
  });
  /** The key the account rotated away from. */
  const oldKeyId = Buffer.from('FICTIONAL-OLD-KEY').toString('base64');
  const oldKeyData = proto.Message.AppStateSyncKeyData.fromObject({
    keyData: Buffer.alloc(32, 8),
    timestamp: T0 - 1,
  });
  const keys = { [keyId]: keyData, [oldKeyId]: oldKeyData };
  await sdk.keys.set({ 'app-state-sync-key': keys });
  sdk.creds.myAppStateKeyId = keyId;
  const collections = new Map<
    string,
    { state: LTHashState; patches: Uint8Array[] }
  >();
  const collection = (name: string) => {
    let found = collections.get(name);
    if (!found)
      collections.set(name, (found = { state: newLTHashState(), patches: [] }));
    return found;
  };
  sdk.respond((node) => {
    if (node.tag !== 'iq' || node.attrs.xmlns !== 'w:sync:app:state') return;
    const sync = (node.content as BinaryNode[])[0]!;
    const requested = (sync.content as BinaryNode[])[0]!;
    const name = requested.attrs.name!;
    const server = collection(name);
    const from = Number(requested.attrs.version);
    const uploaded = (requested.content as BinaryNode[] | undefined)?.find(
      (child) => child.tag === 'patch',
    );
    const result = (
      content: BinaryNode[],
      version: number,
      extra = {},
    ): BinaryNode => ({
      tag: 'iq',
      attrs: { id: node.attrs.id!, type: 'result', from: 's.whatsapp.net' },
      content: [
        {
          tag: 'sync',
          attrs: {},
          content: [
            {
              tag: 'collection',
              attrs: {
                name,
                version: String(version),
                has_more_patches: 'false',
                ...extra,
              },
              content,
            },
          ],
        },
      ],
    });
    if (uploaded) {
      if (from !== server.patches.length)
        return result(
          [{ tag: 'error', attrs: { code: '409', text: 'conflict' } }],
          from,
          { type: 'error' },
        );
      const version = from + 1;
      const patch = proto.SyncdPatch.decode(uploaded.content as Uint8Array);
      // As it goes to the other devices. Its hash is not kept, as nobody checks it.
      patch.version = { version };
      server.state = { ...server.state, version };
      server.patches.push(proto.SyncdPatch.encode(patch).finish());
      return result([], version);
    }
    const newer = server.patches.slice(from);
    return result(
      newer.length
        ? [
            {
              tag: 'patches',
              attrs: {},
              content: newer.map((patch) => ({
                tag: 'patch',
                attrs: {},
                content: patch,
              })),
            },
          ]
        : [],
      server.patches.length,
    );
  });
  return {
    /** A patch another device of the account uploaded; returns the new version. */
    async otherDevice(
      create: WAPatchCreate,
      key: 'current' | 'old' = 'current',
    ): Promise<number> {
      const server = collection(create.type);
      const { patch, state } = await encodeSyncdPatch(
        create,
        key === 'old' ? oldKeyId : keyId,
        server.state,
        async (id) => keys[id],
      );
      patch.version = { version: state.version };
      server.state = state;
      server.patches.push(proto.SyncdPatch.encode(patch).finish());
      return state.version;
    },
    state: (name: string) => collection(name).state,
  };
}

/** The account's phone, with sessions both ways to this companion device. */
async function placeholderPhone(sdk: Sdk) {
  const phone = await sdk.device(jids.meDevicePn);
  await sdk.sock.signalRepository.injectE2ESession({
    jid: jids.phonePn,
    session: await phone.bundle(),
  });
  return phone;
}

/** The phone's PLACEHOLDER_MESSAGE_RESEND answer for the request the SDK sent. */
async function phoneAnswers(
  sdk: Sdk,
  phone: Device,
  id: string,
  envelope: string,
) {
  const request = sdk.sent.find(
    (node) => node.tag === 'message' && node.attrs.category === 'peer',
  );
  if (!request?.attrs.id)
    throw new Error('The SDK sent no placeholder resend request');
  await sdk.receive(
    await stanza(
      phone,
      jids.meDevicePn,
      { id: envelope, from: jids.phonePn, category: 'peer', type: 'text' },
      {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type
            .PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
          peerDataOperationRequestResponseMessage: {
            peerDataOperationRequestType:
              proto.Message.PeerDataOperationRequestType
                .PLACEHOLDER_MESSAGE_RESEND,
            stanzaId: request.attrs.id,
            peerDataOperationResult: [
              {
                placeholderMessageResendResponse: {
                  webMessageInfoBytes: proto.WebMessageInfo.encode({
                    key: { remoteJid: jids.anaLid, fromMe: false, id },
                    messageTimestamp: T0,
                    message: withSecret({
                      conversation: 'Reenviada pelo telefone',
                    }),
                  }).finish(),
                },
              },
            ],
          },
        },
      },
    ),
  );
}

/** Runs every scenario on its own fresh offline SDK socket. */
export async function generateFixtures(): Promise<Fixture[]> {
  const fixtures: Fixture[] = [];
  for (const scenario of scenarios) {
    const sdk = await offlineSdk();
    try {
      const returned = await scenario.run(sdk);
      const volatile = new Map<string, string>();
      let n = 0;
      for (const id of sdk.generatedIds)
        if (!id.startsWith('FICTIONAL')) volatile.set(id, `sdk-id-${++n}`);
      fixtures.push({
        name: scenario.name,
        input: scenario.input,
        steps: [...sdk.events],
        volatile,
        ...(returned ? { returned } : {}),
      });
    } finally {
      await sdk.close();
    }
  }
  return fixtures;
}
