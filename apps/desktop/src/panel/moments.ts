import type { Message } from '../conversation/message.ts';
import { tickOf } from '../conversation/people.ts';
import type { IconName } from '../list/icons.tsx';

/** One thing that happened to an own message of a direct chat, or that nobody saw happen. */
export type Moment = {
  name: string;
  icon: IconName;
  tone: 'read' | 'bad' | '';
  /** In milliseconds. Null when this account did not see the hour. */
  at: number | null;
  /** Whether it is known to have happened, also without its hour. */
  known: boolean;
};

/** What became of it, in order. Nothing is there that is only supposed. */
export function momentsOf(
  { status, jid, timestamp, times }: Message,
  readReceipts: boolean | null,
): Moment[] {
  const sent = timestamp === null ? null : timestamp * 1000;
  if (status !== null && status <= 0)
    return [
      {
        name: 'Não enviada',
        icon: 'alert',
        tone: 'bad',
        at: sent,
        known: true,
      },
    ];
  if (status === 1)
    return [
      { name: 'Enviando', icon: 'clock', tone: '', at: sent, known: true },
    ];
  const { delivered, played } = times;
  const read = readReceipts === false ? null : times.read;
  const reached = tickOf(status, jid, readReceipts) ?? 0;
  const wasRead = read !== null || reached > 3;
  const arrived = delivered !== null || wasRead || reached === 3;
  const left = arrived || played !== null || reached === 2;
  return [
    {
      name: 'Enviada',
      icon: 'sent',
      tone: '',
      at: left ? sent : null,
      known: left,
    },
    {
      name: 'Entregue',
      icon: 'delivered',
      tone: '',
      at: delivered,
      known: arrived,
    },
    {
      name: 'Lida',
      icon: 'delivered',
      tone: wasRead ? 'read' : '',
      at: read,
      known: wasRead,
    },
    // The setting is not about voice messages, says WhatsApp's help. Nobody says that one was not
    // played.
    ...(played === null
      ? []
      : [
          {
            name: 'Ouvida',
            icon: 'audio',
            tone: 'read',
            at: played,
            known: true,
          } as const,
        ]),
  ];
}
