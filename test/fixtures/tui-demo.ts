/** Fictional account for the TUI: no session, database, socket or WhatsApp connection. */
import type { WAMessage } from 'baileys';
import { messageOutput } from '../../src/output.js';
import type { RequestRecord } from '../../src/store-types.js';
import type { Attempt, Message, TuiCall } from '../../src/tui-model.js';
import { liveResponse } from './responses.js';

/** 2024-03-12, a Tuesday, at 16:42 local time. */
export const demoNow = new Date(2024, 2, 12, 16, 42).getTime();
const minutes = (value: number) => Math.floor(demoNow / 1000) - value * 60;
const pn = (suffix: number) =>
  `120255501${String(suffix).padStart(2, '0')}@s.whatsapp.net`;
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
  reactions?: [string, number][];
};
const names: Record<string, string> = {
  [pn(1)]: 'Marina Duarte',
  [pn(2)]: 'Otávio Reis',
  [pn(3)]: 'Lívia Prado',
  [pn(4)]: 'Seu Nélio, marcenaria',
  [pn(5)]: 'Cecília',
  [pn(6)]: 'Clínica Horizonte',
  [pn(7)]: 'Bruno Sá',
  [pn(8)]: 'Tereza Pinho',
};

const chats: { jid: string; name?: string; unread?: number; lines: Line[] }[] =
  [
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
        { ago: 64, from: marina, text: 'Boa tarde! Consegui medir a parede' },
        {
          ago: 63,
          from: marina,
          message: {
            imageMessage: {
              mimetype: 'image/jpeg',
              fileLength: 284000,
              caption:
                'Tem 2,40 m de ponta a ponta, mas o rodapé come uns 2 cm',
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
                    'Tem 2,40 m de ponta a ponta, mas o rodapé come uns 2 cm',
                },
              },
            },
          },
        },
        {
          ago: 41,
          from: marina,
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
      lines: [
        { ago: 130, from: pn(5), text: 'Te ligo mais tarde então, beijo' },
      ],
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
      jid: '120363000000000002@g.us',
      name: 'Condomínio Ipê',
      lines: [
        {
          ago: 1700,
          from: pn(8),
          text: 'O elevador de serviço volta a funcionar amanhã às 8h',
        },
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
      jid: pn(8),
      lines: [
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
    data: { key, kind: operation.kind, jid: operation.jid, messageId },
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
      message: line.message ?? { conversation: line.text ?? '' },
      ...(line.status === undefined ? {} : { status: line.status }),
    } as WAMessage,
    {
      reactions: (line.reactions ?? []).map(([emoji]) => ({
        emoji,
        fromMe: true,
        sender: null,
        timestamp: at,
      })),
    },
  );
  history.set(jid, [message, ...(history.get(jid) ?? [])]);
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

/** Answers like a connected runtime and "sends" only into memory. */
export const demoCall: TuiCall = async (command) => {
  switch (command.command) {
    case 'status':
      return liveResponse({
        accountJid: '12025550199:3@s.whatsapp.net',
        accountLid: null,
      });
    case 'chats': {
      if (command.archived === true || command.offset > 0)
        return liveResponse([]);
      const rows = chats
        .filter(
          (chat) =>
            (!command.unread || chat.unread) &&
            (!command.kinds || chat.jid.endsWith('@g.us')),
        )
        .map(({ jid, name, unread }) => {
          const last = history.get(jid)![0]!;
          return {
            jid,
            name: name ?? null,
            unread: !!unread,
            unreadCount: unread ?? 0,
            archived: false,
            activity: { timestamp: last.timestamp },
            lastMessage: {
              id: last.id,
              fromMe: last.fromMe,
              contentType: last.contentType,
            },
            contact: jid.endsWith('@g.us')
              ? null
              : {
                  phone: jid.endsWith('@lid') ? null : `+${jid.split('@')[0]}`,
                  mapping: 'unknown',
                  labels: names[jid]
                    ? [{ field: 'name', value: names[jid], jid }]
                    : [{ field: 'notify', value: 'Joana', jid }],
                },
          };
        })
        .toSorted(
          (a, b) => (b.activity.timestamp ?? 0) - (a.activity.timestamp ?? 0),
        );
      return liveResponse(rows);
    }
    case 'messages':
      return liveResponse(
        (history.get(command.jid) ?? []).slice(
          command.offset,
          command.offset + command.limit,
        ),
      );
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
          ? attempts
              .filter((row) => row.sequence > command.after)
              .slice(command.tail ? -command.tail : 0)
              .slice(0, 100)
          : [{ sequence, at: demoNow, kind: 'connection', data: {} }],
      );
    case 'request':
      return liveResponse(requests.get(command.key) ?? null);
    case 'send': {
      const id = `FICTIONAL-SENT-${sequence + 1}`;
      add(
        command.jid,
        { ago: 0, own: 'here', status: 2, text: command.text },
        id,
      );
      return liveResponse(
        recordAttempt(
          { kind: 'send', jid: command.jid, text: command.text },
          minutes(0),
          command.key,
          2,
          id,
        ),
      );
    }
  }
};
