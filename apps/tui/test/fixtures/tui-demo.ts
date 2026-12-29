/** Fictional account for the TUI: no session, database, socket or WhatsApp connection. */
import type { WAMessage } from 'baileys';
import { messageOutput } from '../../../../src/output.js';
import type {
  Joined,
  PendingChatState,
  RequestRecord,
} from '../../../../src/store-types.js';
import { jidsOf } from '../../src/tui-chats.js';
import type { Attempt, Message, TuiCall } from '../../src/tui-types.js';
import { liveResponse } from '../../../../test/fixtures/responses.js';

/** 2024-03-12, a Tuesday, at 16:42 local time. */
export const demoNow = new Date(2024, 2, 12, 16, 42).getTime();
const minutes = (value: number) => Math.floor(demoNow / 1000) - value * 60;
const pn = (suffix: number) =>
  `120255501${String(suffix).padStart(2, '0')}@s.whatsapp.net`;
const demoAccount = '12025550199@s.whatsapp.net';
export const marina = pn(1);
export const group = '120363000000000001@g.us';

type Line = {
  ago: number;
  text?: string;
  from?: string;
  /** Own message: written on a phone, by an agent, or here. */
  own?: 'device' | 'agent' | 'here';
  status?: number;
  message?: WAMessage['message'];
  /** A system notice of this type, with no content. */
  stub?: number;
  reactions?: [string, number][];
  edited?: boolean;
  /** This line is a reaction to that line of the same chat. */
  reactsTo?: { line: number; emoji: string };
};
type DemoChat = {
  jid: string;
  name?: string;
  /** null: unread, without a known number. */
  unread?: number | null;
  archived?: boolean;
  pending?: PendingChatState;
  lines: Line[];
};
/** Refuses reactions, as a community's announcement group does. */
export const announcements = '120363000000000002@g.us';
const names: Record<string, string> = {
  [pn(1)]: 'Marina Duarte',
  [pn(2)]: 'Otávio Reis',
  [pn(3)]: 'Lívia Prado',
  [pn(4)]: 'Seu Nélio, marcenaria',
  [pn(5)]: 'Cecília',
  [pn(6)]: 'Clínica Horizonte',
  [pn(7)]: 'Bruno Sá',
  [pn(8)]: 'Tereza Pinho',
  [pn(9)]: 'Helena Couto',
};
/** One person: old messages under the phone number, new ones under the LID. */
export const helenaPn = pn(9);
export const helenaLid = '123450009@lid';
names[helenaLid] = 'Helena Couto';
const helenaPhone = `+${helenaPn.split('@')[0]}`;
/**
 * What the runtime knows of Helena: only the number's half (`before`), both as
 * one person, or two people after contradictory evidence.
 */
export const helena: { pair: 'before' | 'joined' | 'conflict' } = {
  pair: 'joined',
};
const joinedOf = (jid: string): Joined | undefined =>
  helena.pair === 'joined' && [helenaLid, helenaPn].includes(jid)
    ? { jid: helenaLid, jids: [helenaLid, helenaPn] }
    : undefined;
/** A half that was not observed yet, or that the other one names in `chats`. */
const unknownHalf = (jid: string) =>
  helena.pair === 'before' && jid === helenaLid;
const isRow = (jid: string) =>
  !unknownHalf(jid) && (joinedOf(jid)?.jid ?? jid) === jid;

const chats: DemoChat[] = [
  {
    jid: marina,
    unread: 0,
    lines: [
      {
        ago: 1500,
        from: marina,
        text: 'Oi! Vocês entregam a estante montada ou eu preciso contratar alguém?',
      },
      {
        ago: 1496,
        own: 'agent',
        status: 4,
        text: 'Oi, Marina! A montagem está incluída. A equipe leva cerca de *duas horas* e recolhe a embalagem.',
      },
      {
        ago: 1490,
        from: marina,
        text: 'Perfeito, então pode reservar 🙌',
        reactions: [['❤️', 1]],
      },
      {
        ago: 64,
        from: marina,
        message: {
          extendedTextMessage: {
            text: 'Boa tarde! Consegui medir a parede',
            contextInfo: { isForwarded: true, forwardingScore: 1 },
          },
        },
      },
      {
        ago: 63,
        from: marina,
        message: {
          imageMessage: {
            mimetype: 'image/jpeg',
            fileLength: 284000,
            caption:
              'Tem *2,40 m* de ponta a ponta, mas o rodapé come uns 2 cm',
          },
        },
      },
      {
        ago: 58,
        own: 'agent',
        status: 4,
        message: {
          extendedTextMessage: {
            text: 'Obrigado pela foto! Com 2,38 m livres, o módulo de *2,20 m* cabe com folga dos dois lados. Quer que eu mantenha a entrega de quinta?',
            contextInfo: {
              stanzaId: 'x',
              participant: marina,
              quotedMessage: {
                conversation:
                  'Tem *2,40 m* de ponta a ponta, mas o rodapé come uns 2 cm',
              },
            },
          },
        },
      },
      {
        ago: 41,
        from: marina,
        edited: true,
        text: 'Quero sim. De manhã seria melhor, saio às 13h',
      },
      {
        ago: 39,
        own: 'agent',
        status: 4,
        text: 'Combinado: quinta, entre 9h e 11h.',
      },
      {
        ago: 38,
        own: 'agent',
        status: 3,
        message: {
          documentMessage: {
            mimetype: 'application/pdf',
            fileName: 'pedido-estante.pdf',
            fileLength: 91000,
          },
        },
      },
      {
        ago: 12,
        own: 'device',
        status: 3,
        text: 'Marina, aqui é do escritório. Já deixei a portaria avisada.',
      },
      { ago: 3, from: marina, text: 'Ótimo, muito obrigada!' },
    ],
  },
  {
    jid: group,
    name: 'Entregas da semana',
    unread: 4,
    lines: [
      { ago: 52, from: pn(2), text: 'Van carregada, saindo agora' },
      {
        ago: 50,
        own: 'agent',
        status: 3,
        text: 'Rota de hoje: Jardim Aurora, Vila Nova e Centro.',
      },
      { ago: 22, from: pn(7), text: 'Centro com trânsito parado' },
      {
        ago: 7,
        from: pn(2),
        text: 'Terminei a Vila Nova, faltam duas paradas. Devo chegar no Centro perto das cinco e meia',
      },
      {
        ago: 5,
        from: pn(7),
        reactsTo: { line: 1, emoji: '✅' },
      },
    ],
  },
  {
    jid: pn(3),
    unread: 1,
    lines: [
      {
        ago: 18,
        from: pn(3),
        message: {
          audioMessage: { mimetype: 'audio/ogg', fileLength: 41000 },
        },
      },
    ],
  },
  {
    jid: helenaLid,
    unread: null,
    lines: [
      {
        ago: 26,
        from: helenaLid,
        text: 'Pode ser na cor *carvalho claro*, a mesma da porta?',
      },
    ],
  },
  {
    jid: helenaPn,
    lines: [
      { ago: 3200, from: helenaPn, text: 'Vocês fazem mesa sob medida?' },
      {
        ago: 3100,
        own: 'device',
        status: 4,
        text: 'Helena, o orçamento da mesa segue válido até sexta.',
      },
    ],
  },
  {
    jid: '5561990000101@s.whatsapp.net',
    lines: [
      {
        ago: 44,
        from: '5561990000101@s.whatsapp.net',
        text: 'Segue o comprovante do sinal',
      },
      { ago: 43, own: 'device', reactsTo: { line: 0, emoji: '👍' } },
    ],
  },
  {
    jid: pn(4),
    lines: [
      {
        ago: 95,
        own: 'agent',
        status: 4,
        text: 'Recebemos as portas, ficaram ótimas. O pagamento sai na sexta.',
      },
    ],
  },
  {
    jid: pn(5),
    lines: [{ ago: 130, from: pn(5), text: 'Te ligo mais tarde então, beijo' }],
  },
  {
    jid: pn(6),
    lines: [
      {
        ago: 1290,
        own: 'device',
        status: 2,
        message: {
          documentMessage: {
            mimetype: 'application/pdf',
            fileName: 'orcamento-recepcao.pdf',
            fileLength: 1240000,
          },
        },
      },
    ],
  },
  {
    jid: announcements,
    name: 'Condomínio Ipê',
    lines: [
      {
        ago: 1700,
        from: pn(8),
        text: 'O elevador de serviço volta a funcionar amanhã às 8h',
      },
      // Still encrypted: the runtime refuses to mark or archive over it.
      { ago: 1690, from: pn(8), stub: 2 },
    ],
  },
  {
    jid: '123450001@lid',
    lines: [
      {
        ago: 2900,
        from: '123450001@lid',
        text: 'Vi o anúncio da mesa. Ainda está disponível?',
      },
    ],
  },
  {
    jid: pn(7),
    lines: [
      {
        ago: 4500,
        own: 'agent',
        status: 3,
        text: 'Bruno, o conserto ficou pronto. Pode retirar até sábado.',
      },
    ],
  },
  {
    jid: 'status@broadcast',
    lines: [{ ago: 9, from: pn(8), text: 'Publicação no status' }],
  },
  {
    jid: '5561990000102@s.whatsapp.net',
    archived: true,
    lines: [
      {
        ago: 9000,
        from: '5561990000102@s.whatsapp.net',
        text: 'Obrigado pelo atendimento!',
      },
    ],
  },
  // History sync leaves chats that hold only the encryption notice: more than
  // one of the runtime's pages, and newer than most conversations.
  ...Array.from({ length: 120 }, (_, index) => ({
    jid: `98765${String(index).padStart(4, '0')}@lid`,
    lines: [{ ago: 10 + index / 60, stub: 39 }],
  })),
  {
    jid: pn(8),
    lines: [
      // More than two pages of history, to open a message from its start.
      {
        ago: 400000,
        from: pn(8),
        text: 'Guarde o molde da *cristaleira*, vou precisar dele no ano que vem',
      },
      ...Array.from({ length: 170 }, (_, index) => ({
        ago: 390000 - index * 2000,
        text: `Medida ${index + 1} conferida`,
        ...(index % 3
          ? { from: pn(8) }
          : { own: 'device' as const, status: 4 }),
      })),
      {
        ago: 7300,
        from: pn(8),
        message: { stickerMessage: { mimetype: 'image/webp' } },
      },
    ],
  },
];

const history = new Map<string, Message[]>();
const attempts: {
  sequence: number;
  at: number;
  data: Omit<Attempt, 'sequence' | 'at'>;
}[] = [];
const requests = new Map<string, RequestRecord>();
const arrivals: { sequence: number; at: number; data: object }[] = [];
let sequence = 0;

function recordAttempt(
  operation: RequestRecord['operation'],
  at: number,
  key: string,
  status: number,
  messageId: string | null,
): RequestRecord {
  const request: RequestRecord = {
    key,
    operation,
    messageId,
    attempt: 'sdk-returned',
    acceptance: status >= 2 ? 'server-ack' : 'unknown',
    delivery: status >= 3 ? 'delivered' : 'unknown',
    read: status >= 4 ? 'read' : 'unknown',
    errorObserved: false,
    ...(messageId
      ? {}
      : {
          appStateResponse: {
            collection: 'regular_low',
            version: 7,
            serverVersion: 7,
            receivedAt: at * 1000,
            status: 'version-matched',
          },
        }),
  };
  requests.set(key, request);
  attempts.push({
    sequence: ++sequence,
    at: at * 1000,
    data: {
      key,
      kind: operation.kind,
      ...(operation.jid ? { jid: operation.jid } : {}),
      messageId,
    },
  });
  return request;
}

function add(jid: string, line: Line, id: string): void {
  const isGroup = jid.endsWith('@g.us');
  const at = minutes(line.ago);
  const message = messageOutput(
    {
      key: {
        remoteJid: jid,
        id,
        fromMe: !!line.own,
        ...(isGroup && line.from ? { participant: line.from } : {}),
      },
      messageTimestamp: at,
      ...(line.stub
        ? { messageStubType: line.stub }
        : {
            message: line.reactsTo
              ? { reactionMessage: { text: line.reactsTo.emoji } }
              : (line.message ?? { conversation: line.text ?? '' }),
          }),
      ...(line.status === undefined ? {} : { status: line.status }),
    } as WAMessage,
    {
      edited: line.edited ?? false,
      reactions: (line.reactions ?? []).map(([emoji]) => ({
        emoji,
        fromMe: true,
        sender: null,
        timestamp: at,
      })),
      ...(isGroup && line.own ? { receipts: { delivered: 2, read: 1 } } : {}),
    },
  );
  const before = history.get(jid) ?? [];
  if (line.reactsTo)
    before.at(-1 - line.reactsTo.line)!.reactions.push({
      emoji: line.reactsTo.emoji,
      fromMe: !!line.own,
      sender: message.participant,
      timestamp: at,
    });
  history.set(jid, [message, ...before]);
}

const planned = chats
  .flatMap(({ jid, lines }) =>
    lines.map((line, index) => ({
      jid,
      line,
      id: `FICTIONAL-${jid.slice(0, 18)}-${index}`,
    })),
  )
  .toSorted((a, b) => b.line.ago - a.line.ago);
for (const { jid, line, id } of planned) {
  add(jid, line, id);
  if (line.own === 'agent')
    recordAttempt(
      line.message?.documentMessage
        ? {
            kind: 'send-file',
            jid,
            path: `/tmp/${line.message.documentMessage.fileName}`,
            mime: 'application/pdf',
            caption: '',
            bytes: 1,
            sha256: '',
          }
        : {
            kind: 'send',
            jid,
            text: line.text ?? line.message?.extendedTextMessage?.text ?? '',
          },
      minutes(line.ago),
      `agent-${id}`,
      line.status ?? 2,
      id,
    );
}
recordAttempt(
  { kind: 'mark-read', jid: marina, value: true },
  minutes(37),
  'agent-read-1',
  2,
  null,
);
recordAttempt(
  { kind: 'archive', jid: pn(4), value: true },
  minutes(20),
  'agent-archive-1',
  2,
  null,
);

/** The whole conversation, newest first, each message under its own JID. */
const rowsOf = (jid: string): Message[] =>
  unknownHalf(jid)
    ? []
    : jidsOf({ jid, joined: joinedOf(jid) })
        .flatMap((half) => history.get(half) ?? [])
        .toSorted((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

/** The newest message a person sent here, which guards archive and read marks. */
const latestIncoming = (jid: string) =>
  rowsOf(jid).find(
    (row) =>
      !row.fromMe &&
      (row.contentType !== 'reactionMessage' || row.stubType === 2) &&
      (!row.stubType || row.stubType === 2),
  ) ?? null;

const reactedId = 'FICTIONAL-REACTED-';

/** The chat whose state answers for this JID. */
const chatOf = (jid: string) =>
  chats.find((chat) => chat.jid === (joinedOf(jid)?.jid ?? jid));

/** The row fields `chat` and `chats` share. */
function state(
  { name, unread, archived, pending = {} }: DemoChat,
  jid: string,
) {
  const joined = joinedOf(jid);
  return {
    jid,
    ...(joined ? { joined } : {}),
    name: name ?? null,
    unread: pending.unread ? null : unread === null || !!unread,
    unreadCount: pending.unread ? null : unread === undefined ? 0 : unread,
    archived: !!archived,
    pending,
    latestIncoming: latestIncoming(jid),
    // As in the runtime, a reaction it sent is no activity.
    activity: {
      timestamp: rowsOf(jid).find(({ id }) => !id?.startsWith(reactedId))!
        .timestamp,
    },
  };
}

/** A fictional message arrives now, as the runtime journals a live one. */
export function receive(suffix: number, text: string): void {
  const jid = pn(suffix);
  const id = `FICTIONAL-RECEIVED-${++sequence}`;
  add(jid, { ago: 0, from: jid, text }, id);
  const chat = chats.find((item) => item.jid === jid)!;
  chat.unread = (chat.unread ?? 0) + 1;
  arrivals.push({
    sequence,
    at: demoNow,
    data: { type: 'notify', keys: [{ remoteJid: jid, id, fromMe: false }] },
  });
}

/** Answers like a connected runtime and "sends" only into memory. */
export const demoCall: TuiCall = async (command) => {
  switch (command.command) {
    case 'status':
      return liveResponse({
        accountJid: '12025550199:3@s.whatsapp.net',
        accountLid: null,
      });
    case 'chats': {
      const rows = chats
        .filter(
          (chat) =>
            isRow(chat.jid) &&
            (command.archived === undefined ||
              (command.archived === true) === !!chat.archived) &&
            (!command.unread ||
              (chat.pending?.unread
                ? chat.pending.unread.value
                : chat.unread === null || chat.unread)) &&
            (!command.kinds || chat.jid.endsWith('@g.us')),
        )
        .map((chat) => {
          const { jid } = chat;
          const rows = rowsOf(jid);
          const pair = [helenaLid, helenaPn].includes(jid) && helena.pair;
          const last = rows.find(
            (row) =>
              row.stubType === 2 ||
              (!row.stubType && row.contentType !== 'reactionMessage'),
          );
          return {
            ...state(chat, jid),
            lastMessage: last
              ? {
                  id: last.id,
                  fromMe: last.fromMe,
                  contentType: last.contentType,
                }
              : null,
            contact: jid.endsWith('@g.us')
              ? null
              : {
                  phone:
                    pair === 'joined'
                      ? helenaPhone
                      : jid.endsWith('@lid')
                        ? null
                        : `+${jid.split('@')[0]}`,
                  mapping:
                    pair === 'joined'
                      ? 'known'
                      : pair === 'conflict'
                        ? 'conflict'
                        : 'unknown',
                  labels: names[jid]
                    ? [{ field: 'name', value: names[jid], jid }]
                    : [],
                },
          };
        })
        .toSorted(
          (a, b) => (b.activity.timestamp ?? 0) - (a.activity.timestamp ?? 0),
        )
        .slice(command.offset, command.offset + command.limit);
      return liveResponse(rows);
    }
    case 'chat': {
      const { jid } = command;
      const chat = unknownHalf(jid) ? undefined : chatOf(jid);
      return liveResponse(chat ? state(chat, jid) : null);
    }
    case 'archive':
    case 'mark-read': {
      const { jid, key, value } = command;
      const chat = chatOf(jid)!;
      const waiting = rowsOf(jid).some(({ stubType }) => stubType === 2);
      const newer =
        (latestIncoming(jid)?.id ?? null) !== command.ifLatestIncoming;
      if (newer || waiting)
        return {
          ok: false,
          code: 'PRECONDITION_FAILED',
          error: 'Nothing was changed',
          details: {
            reason: newer ? 'newer-incoming' : 'unavailable-incoming',
          },
        };
      // As in the runtime: an accepted archive is in effect, a read mark stays pending.
      if (command.command === 'archive') chat.archived = value;
      else chat.pending = { unread: { key, value: !value } };
      return liveResponse({
        request: recordAttempt(
          { kind: command.command, jid, value },
          minutes(0),
          key,
          2,
          null,
        ),
        feedback: { latestIncomingChanged: false },
      });
    }
    case 'messages': {
      const joined = joinedOf(command.jid);
      return {
        ...liveResponse(
          rowsOf(command.jid).slice(
            command.offset,
            command.offset + command.limit,
          ),
        ),
        ...(joined ? { joined } : {}),
      };
    }
    case 'search': {
      const plain = (text: string) => text.normalize('NFKC').toLowerCase();
      return liveResponse(
        [...history.values()]
          .flat()
          .filter(({ text }) =>
            plain(text ?? '').includes(plain(command.query)),
          )
          .toSorted((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
          .slice(command.offset, command.offset + command.limit),
      );
    }
    case 'contact':
      return liveResponse({
        mapping: { status: 'unknown' },
        contacts: names[command.jid]
          ? [
              {
                jid: command.jid,
                metadata: { name: { value: names[command.jid] } },
              },
            ]
          : [],
      });
    case 'events':
      return liveResponse(
        command.kind
          ? (command.kind === 'messages.upsert' ? arrivals : attempts)
              .filter((row) => row.sequence > command.after)
              .slice(command.tail ? -command.tail : 0)
              .slice(0, 100)
          : [{ sequence, at: demoNow, kind: 'connection', data: {} }],
      );
    case 'request':
      return liveResponse(requests.get(command.key) ?? null);
    case 'react': {
      const { jid, key, target } = command;
      const choice =
        'emoji' in command
          ? { emoji: command.emoji }
          : { remove: command.remove };
      const rows = history.get(jid)!;
      const refuse = (details: object = {}) => ({
        ok: false,
        code: 'PRECONDITION_FAILED',
        error: 'Nothing was sent',
        details,
      });
      if (jid === announcements)
        return refuse({ reason: 'community-announcement-group' });
      const row = rows.find(
        ({ id, fromMe }) => id === target.id && fromMe === target.fromMe,
      );
      if (!row) {
        const other = joinedOf(jid)?.jids.find((half) => half !== jid);
        return refuse(
          other && history.get(other)!.some(({ id }) => id === target.id)
            ? { storedIn: other }
            : {},
        );
      }
      if (joinedOf(jid) && jid === helenaPn)
        return refuse({ reason: 'cross-domain-route' });
      const id = `${reactedId}${sequence + 1}`;
      add(
        jid,
        {
          ago: 0,
          own: 'here',
          status: 2,
          message: {
            reactionMessage: { text: 'emoji' in choice ? choice.emoji : '' },
          },
        },
        id,
      );
      // A new row: what was already read must not change by itself.
      history.set(
        jid,
        history.get(jid)!.map((item) =>
          item === row
            ? {
                ...row,
                reactions: [
                  ...row.reactions.filter(({ fromMe }) => !fromMe),
                  ...('emoji' in choice
                    ? [
                        {
                          emoji: choice.emoji,
                          fromMe: true,
                          sender: null,
                          timestamp: minutes(0),
                        },
                      ]
                    : []),
                ],
              }
            : item,
        ),
      );
      return liveResponse(
        recordAttempt(
          { kind: 'react', jid, target, ...choice },
          minutes(0),
          key,
          2,
          id,
        ),
      );
    }
    case 'send': {
      const id = `FICTIONAL-SENT-${sequence + 1}`;
      const { jid, text, quote } = command;
      const quoted = history
        .get(jid)
        ?.find((row) => row.id === quote?.id && row.fromMe === quote?.fromMe);
      // As in the runtime, a number known to continue in a LID is sent there.
      const stored = jid === helenaPn ? (joinedOf(jid)?.jid ?? jid) : jid;
      if (quote && (!quoted?.text || stored !== jid))
        return {
          ok: false,
          code: 'PRECONDITION_FAILED',
          error: 'Quote requires stored text',
        };
      add(
        stored,
        {
          ago: 0,
          own: 'here',
          status: 2,
          ...(quoted
            ? {
                message: {
                  extendedTextMessage: {
                    text,
                    contextInfo: {
                      stanzaId: quoted.id,
                      participant:
                        quoted.participant ??
                        (quoted.fromMe ? demoAccount : jid),
                      quotedMessage: { conversation: quoted.text },
                    },
                  },
                },
              }
            : { text }),
        },
        id,
      );
      return liveResponse(
        recordAttempt(
          { kind: 'send', jid, text, ...(quote ? { quote } : {}) },
          minutes(0),
          command.key,
          2,
          id,
        ),
      );
    }
  }
};
