import { useState } from 'react';
import { mediaKind } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import { oneLine, saidWithNames } from '../list/text.ts';
import './pinning.css';

/** One line of a message, or what it carries. */
export function lineOf(
  { text, mentions, contentType }: Message,
  name: (jid: string) => string,
): string {
  return (
    oneLine(saidWithNames((text ?? '').slice(0, 300), mentions, name)) ||
    mediaKind(contentType)?.[1] ||
    'Mensagem'
  );
}

/** The pinned messages of the chat, one at a time: a click goes to it and shows the next. */
export function PinnedBar({
  messages,
  name,
  onOpen,
  onMenu,
}: {
  /** The newest message first. */
  messages: readonly Message[];
  name: (jid: string) => string;
  onOpen: (id: string) => void;
  onMenu: (message: Message, at: MenuPlace) => void;
}) {
  const [turn, setTurn] = useState(0);
  const keys = messages.map(({ key }) => key).join(' ');
  const [of, setOf] = useState(keys);
  // Others are pinned: it starts at the newest again.
  if (of !== keys) {
    setOf(keys);
    setTurn(0);
  }
  const at = turn % messages.length;
  const message = messages[at]!;
  return (
    <div className="pinned">
      <button
        type="button"
        className="line"
        title="Ir para a mensagem fixada"
        onClick={() => {
          if (message.id) onOpen(message.id);
          setTurn(at + 1);
        }}
      >
        <Icon name="pin" label="Mensagem fixada" />
        <bdi>{lineOf(message, name)}</bdi>
        {messages.length > 1 && (
          <span>
            {at + 1} de {messages.length}
          </span>
        )}
      </button>
      <button
        type="button"
        className="open"
        aria-label="Abrir menu da mensagem fixada"
        aria-haspopup="menu"
        onClick={(event) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          onMenu(message, { x: left, y: bottom });
        }}
      >
        <Icon name="menu" />
      </button>
    </div>
  );
}
