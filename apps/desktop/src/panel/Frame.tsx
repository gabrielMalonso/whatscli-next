import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { People } from '../conversation/people.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { Nothing } from '../list/Nothing.tsx';
import { listTime } from '../list/text.ts';
import { arrive } from './moves.ts';

export function Frame({
  name,
  whose,
  onBack,
  onClose,
  children,
}: {
  name: string;
  whose: Named | null;
  /** To the panel that this one was opened from. */
  onBack?: (() => void) | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => arrive(panel.current!), []);
  // What was clicked to come here is gone, and the keyboard with it.
  useLayoutEffect(() => back.current?.focus(), []);
  return (
    <section ref={panel} className="panel" aria-label={name}>
      <header>
        {onBack && (
          <button
            ref={back}
            type="button"
            className="only-icon"
            aria-label="Voltar"
            onClick={onBack}
          >
            <Icon name="back" />
          </button>
        )}
        <button
          type="button"
          className="only-icon"
          aria-label="Fechar painel"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
        <h2>{name}</h2>
        {whose && <Whose part={whose} />}
      </header>
      {children}
    </section>
  );
}

/**
 * Below what is listed: what is missing, or how that goes. With an icon it stands in the middle of a
 * panel that has nothing else.
 */
export const Hint = ({
  icon,
  children,
}: {
  icon?: IconName | false | undefined;
  children: ReactNode;
}) => (
  <div className={icon ? 'hint alone' : 'hint'} role="status">
    {icon ? <Nothing icon={icon} text={children} /> : children}
  </div>
);

type Sent = {
  fromMe: boolean;
  participant: string | null;
  timestamp: number | null;
};

/** `title` is the name of the chat, whose messages without a participant are of the person. */
export const authorOf = (
  { fromMe, participant }: Sent,
  people: People,
  title: string,
): string => (fromMe ? 'Você' : participant ? people.name(participant) : title);

/** Who wrote a message, and when. */
export function Author({
  message,
  people,
  title,
  now,
}: {
  message: Sent;
  people: People;
  title: string;
  now: Date;
}) {
  return (
    <span className="author">
      <bdi>{authorOf(message, people, title)}</bdi>
      <time>{listTime(message.timestamp, now)}</time>
    </span>
  );
}
