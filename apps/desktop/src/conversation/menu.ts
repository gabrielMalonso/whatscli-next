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
import type { MenuPlace } from '../actions/Floating.tsx';
import type { MenuItem } from '../actions/Menu.tsx';
import { forwardable } from '../forward/forwarding.ts';
import { downloadable } from '../media/downloads.ts';
import { selectable } from '../select/choosing.ts';
import type { ChatAddress, Selector } from './address.ts';
import { pinKey } from './message.ts';
import type { Message } from './message.ts';
import { heartWords, lookIn } from '../stickers/favoring.ts';
import type { Favoring } from '../stickers/favoring.ts';
import { isPerson } from './people.ts';
import { quotable } from './writing.ts';

/** What an action needs to know of the open chat. */
export type Acting = {
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  favoring: Favoring;
  changing: ReadonlyMap<string, Change>;
  /** The `pinKey` of each pinned message. */
  pinned: ReadonlySet<string>;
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

/**
 * Puts the sticker of a message among the favorites of WhatsApp, or takes it out. Null without one
 * that can be a favorite.
 */
export function hearting(message: Message, { favoring }: Acting) {
  const look = lookIn(favoring.snapshot(), message);
  const on = look !== 'off';
  return (
    look && {
      label: heartWords(on),
      icon: on ? ('unheart' as const) : ('heart' as const),
      run: () => favoring.set(message.media!.sticker!.sha256, !on, message),
    }
  );
}

/** Takes the account's reaction off a message. Null while another is on its way, or where the runtime would refuse. */
export function unreact(
  message: Message,
  { chat, online, doing, reread }: Acting,
): (() => void) | null {
  const target = !doing.reacting().has(message.key) && reactable(message, chat);
  if (!target) return null;
  return () => void doing.react(message, target, null, online, reread);
}

/** What the bar of the pinned messages offers for one. */
export function pinnedMenu(
  message: Message,
  { chat, online, doing, changing, reread }: Acting,
  onOpen: (id: string) => void,
): MenuItem[] {
  const target =
    !changing.has(message.key) &&
    !doing.isUnsurePin(message, false) &&
    reactable(message, chat);
  const { id } = message;
  const items: (MenuItem | false)[] = [
    !!target && {
      label: 'Desafixar',
      icon: 'unpin',
      run: () =>
        void doing.pinMessage({ message, target }, null, online, reread),
    },
    id !== null && {
      label: 'Ir para a mensagem',
      icon: 'forward',
      run: () => onOpen(id),
    },
  ];
  return items.filter((item) => !!item);
}

/** Whether "Dados da mensagem" has something to say: of an own message, to a person or a group. */
export const tellsMore = ({ jid, fromMe, id, deletion }: Message): boolean =>
  (jid.endsWith('@g.us') || isPerson(jid)) && fromMe && !!id && !deletion;

/** The menu of a message, in the order of WhatsApp Web: only what the runtime would do. */
export function menuOf(
  message: Message,
  acting: Acting,
  on: {
    /** What "Copiar" copies, if anything. */
    copied: string | null;
    onInfo: () => void;
    /** Opens the panel with every emoji there. */
    onReact: (target: Selector, at: MenuPlace) => void;
    onReply: () => void;
    onForward: () => void;
    /** With `ask`, the person chooses the place. */
    onDownload: (how?: { ask: boolean }) => void;
    /** How many files came together with this one, and it. */
    together: number;
    onDownloadAll: (how?: { ask: boolean }) => void;
    onPin: () => void;
    onEdit: () => void;
    /** Begins to choose messages, with this one. */
    onSelect: () => void;
    onDelete: () => void;
    /** Of one that waits here to be sent. */
    onGiveUp: (() => void) | null;
  },
): MenuItem[] {
  const { chat, online, doing, changing, reread } = acting;
  const { copied } = on;
  const target = reactable(message, chat);
  const free = !changing.has(message.key);
  const star = starring([message], acting);
  const pinned = acting.pinned.has(pinKey(message));
  const reaction = (target: Selector) => (emoji: string) => {
    const mine = sameEmoji(emoji, message.reaction);
    return {
      label: mine ? `Remover ${emoji}` : `Reagir com ${emoji}`,
      emoji,
      mine,
      // What was drawn is what is done, also if the reaction changed since.
      run: () =>
        void doing.react(message, target, mine ? null : emoji, online, reread),
    };
  };
  const items: (MenuItem | false | null)[] = [
    ...(target ? quickEmoji.map(reaction(target)) : []),
    target && {
      label: 'Outros emojis',
      more: (at) => on.onReact(target, at),
    },
    target && { label: 'Meus emojis', own: reaction(target) },
    tellsMore(message) && {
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
    downloadable(message) && {
      label: 'Baixar',
      icon: 'save',
      run: on.onDownload,
      held: {
        label: 'Salvar como…',
        run: () => on.onDownload({ ask: true }),
      },
    },
    on.together > 1 && {
      label: `Baixar as ${on.together}`,
      icon: 'save',
      run: on.onDownloadAll,
      held: {
        label: `Salvar as ${on.together} em…`,
        run: () => on.onDownloadAll({ ask: true }),
      },
    },
    !!forwardable(message) && {
      label: 'Encaminhar',
      icon: 'share',
      run: on.onForward,
    },
    free &&
      target !== null &&
      !doing.isUnsurePin(message, !pinned) && {
        label: pinned ? 'Desafixar' : 'Fixar',
        icon: pinned ? 'unpin' : 'pin',
        run: pinned
          ? () =>
              void doing.pinMessage({ message, target }, null, online, reread)
          : on.onPin,
      },
    star,
    hearting(message, acting),
    free &&
      !!editable(message, chat) && {
        label: 'Editar',
        icon: 'edit',
        run: on.onEdit,
      },
    selectable(message) &&
      !message.deletion && {
        label: 'Selecionar',
        icon: 'select',
        run: on.onSelect,
      },
    free &&
      !!deletable(message, chat) && {
        label: 'Apagar',
        icon: 'trash',
        apart: true,
        run: on.onDelete,
      },
    on.onGiveUp && {
      label: 'Cancelar envio',
      icon: 'close',
      apart: true,
      run: on.onGiveUp,
    },
  ];
  return items.filter((item) => !!item);
}
