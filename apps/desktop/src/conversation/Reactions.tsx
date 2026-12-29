import {
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import type { KeyboardEvent } from 'react';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { countsOf } from './message.ts';
import type { Message } from './message.ts';
import { reactorsOf } from './people.ts';
import { PeopleContext } from './Text.tsx';

/** Under a bubble: how many reacted with each emoji. A click says who. */
export function Reactions({
  message,
  fresh,
  reacting,
  unreactOf,
}: {
  message: Message;
  /** The message had none before. */
  fresh: boolean;
  /** The emoji on its way, or null. */
  reacting: string | null;
  /** Takes the account's own off, or null where that cannot be done. */
  unreactOf: (message: Message) => (() => void) | null;
}) {
  const [at, setAt] = useState<MenuPlace | null>(null);
  const onClose = useCallback(() => setAt(null), []);
  const { reactions } = message;
  // It would open again by itself with the next one.
  if (at && !reactions.length) setAt(null);
  return (
    <div
      className={fresh ? 'reactions fresh' : 'reactions'}
      aria-label="Reações"
    >
      {reactions.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          title="Ver quem reagiu"
          aria-haspopup="dialog"
          onClick={(event) => {
            const { left, bottom } =
              event.currentTarget.getBoundingClientRect();
            setAt({ x: left, y: bottom });
          }}
        >
          {countsOf(reactions).map(([emoji, count]) => (
            <span key={emoji}>
              {emoji}
              {count > 1 && ` ${count}`}
            </span>
          ))}
        </button>
      )}
      {reacting && (
        <span className="reacting" role="status">
          {reacting}
          <Icon name="clock" label="Reação a caminho" />
        </span>
      )}
      {at && (
        <Reactors
          message={message}
          at={at}
          unreact={reacting ? null : unreactOf(message)}
          onClose={onClose}
        />
      )}
    </div>
  );
}

const step = 48;

function Reactors({
  message,
  at,
  unreact,
  onClose,
}: {
  message: Message;
  at: MenuPlace;
  unreact: (() => void) | null;
  onClose: () => void;
}) {
  const people = useContext(PeopleContext)!;
  useSyncExternalStore(people.subscribe, people.snapshot);
  const who = reactorsOf(message, (jid) => people.isSelf(jid));
  useEffect(
    () => people.want(message.reactions.flatMap(({ sender }) => sender ?? [])),
    [people, message.reactions],
  );
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = event.currentTarget.querySelector('ul')!;
    const button = list.querySelector('button');
    if (event.key === 'ArrowDown' && button !== document.activeElement)
      button?.focus();
    const by = {
      ArrowDown: step,
      ArrowUp: -step,
      PageDown: list.clientHeight,
      PageUp: -list.clientHeight,
      End: list.scrollHeight,
      Home: -list.scrollHeight,
    }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    list.scrollBy({ top: by });
  };
  const count = who.length;
  return (
    <Floating
      role="dialog"
      label="Quem reagiu"
      at={at}
      onClose={onClose}
      onKey={onKey}
    >
      <h4>{count === 1 ? '1 reação' : `${count} reações`}</h4>
      <ul className="reactors">
        {who.map(({ emoji, own, sender }, index) => {
          const line = (
            <>
              <Avatar
                account={people.account}
                jid={sender ?? ''}
                name={own || !sender ? null : people.known(sender)}
              />
              <span>
                <bdi>
                  {own ? 'Você' : sender ? people.name(sender) : 'Alguém'}
                </bdi>
                {own && unreact && <small>Clique para remover</small>}
              </span>
              {emoji}
            </>
          );
          return (
            <li key={index}>
              {own && unreact ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    unreact();
                  }}
                >
                  {line}
                </button>
              ) : (
                line
              )}
            </li>
          );
        })}
      </ul>
    </Floating>
  );
}
