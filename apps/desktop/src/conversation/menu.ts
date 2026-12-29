import { copyText } from '../actions/copy.ts';
import {
  deletable,
  editable,
  quickEmoji,
  reactable,
  sameEmoji,
  starrable,
} from '../actions/doing.ts';
import type { Change, Doing } from '../actions/doing.ts';
import type { MenuItem } from '../actions/Menu.tsx';
import { forwardable } from '../forward/forwarding.ts';
import { inPlace } from '../media/look.ts';
import type { ChatAddress } from './address.ts';
import type { Message } from './message.ts';
import { isPerson } from './people.ts';
import { quotable } from './writing.ts';

/** What an action needs to know of the open chat. */
type Acting = {
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  changing: ReadonlyMap<string, Change>;
  reread: (key: string) => Promise<void>;
};

/** Stars the messages, or unstars them when all are starred. Null when one takes neither. */
export function starring(
  messages: readonly Message[],
  { chat, online, doing, changing, reread }: Acting,
) {
  const named = messages.flatMap((message) => {
    const target = !changing.has(message.key) && starrable(message, chat);
    return target ? [{ message, target }] : [];
  });
  if (named.length < messages.length) return null;
  const value = !messages.length || messages.some(({ starred }) => !starred);
  return {
    label: value ? 'Favoritar' : 'Desfavoritar',
    icon: value ? ('star' as const) : ('unstar' as const),
    run: () =>
      void doing.star(
        named.filter(({ message }) => message.starred !== value),
        value,
        online,
        reread,
      ),
  };
}

/** The menu of a message, in the order of WhatsApp Web: only what the runtime would do. */
export function menuOf(
  message: Message,
  acting: Acting,
  on: {
    /** What "Copiar" copies, if anything. */
    copied: string | null;
    onInfo: () => void;
    onReply: () => void;
    onForward: () => void;
    onKey: () => void;
    onEdit: () => void;
    onDelete: () => void;
  },
): MenuItem[] {
  const { chat, online, doing, changing, reread } = acting;
  const { copied } = on;
  const target = reactable(message, chat);
  const star = starring([message], acting);
  const free = !changing.has(message.key);
  const items: (MenuItem | false | null)[] = [
    ...(target
      ? quickEmoji.map((emoji) => {
          const mine = sameEmoji(emoji, message.reaction);
          return {
            label: mine ? `Remover ${emoji}` : `Reagir com ${emoji}`,
            emoji,
            mine,
            // What was drawn is what is done, also if the reaction changed since.
            run: () =>
              void doing.react(
                message,
                target,
                mine ? null : emoji,
                online,
                reread,
              ),
          };
        })
      : []),
    (message.jid.endsWith('@g.us') || isPerson(message.jid)) &&
      message.fromMe &&
      !!message.id &&
      !message.deletion && {
        label: 'Dados da mensagem',
        icon: 'info',
        run: on.onInfo,
      },
    !!quotable(message, chat) && {
      label: 'Responder',
      icon: 'reply',
      run: on.onReply,
    },
    !!copied && {
      label: 'Copiar',
      icon: 'copy',
      run: () => void copyText(copied, doing),
    },
    !!forwardable(message) && {
      label: 'Encaminhar',
      icon: 'share',
      run: on.onForward,
    },
    inPlace(message) === 'audio' &&
      message.media!.voice && {
        label: 'Chave do Groq',
        icon: 'key',
        run: on.onKey,
      },
    star,
    free &&
      !!editable(message, chat) && {
        label: 'Editar',
        icon: 'edit',
        run: on.onEdit,
      },
    free &&
      !!deletable(message, chat) && {
        label: 'Apagar',
        icon: 'trash',
        apart: true,
        run: on.onDelete,
      },
  ];
  return items.filter((item) => !!item);
}
