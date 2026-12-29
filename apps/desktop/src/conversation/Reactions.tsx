import {
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { countsOf } from './message.ts';
import type { Message } from './message.ts';
import { isPerson } from './people.ts';
import { PeopleContext } from './Text.tsx';

/** Under a bubble: how many reacted with each emoji. A click says who. */
export function Reactions({
  message,
  reacting,
  unreactOf,
}: {
  message: Message;
  /** The emoji on its way, or null. */
  reacting: string | null;
  /** Takes the account's own off, or null where that cannot be done. */
  unreactOf: (message: Message) => (() => void) | null;
}) {
  const [at, setAt] = useState<MenuPlace | null>(null);
  const onClose = useCallback(() => setAt(null), []);
  const { reactions } = message;
  return (
    <div className="reactions" aria-label="Reações">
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
      {at && reactions.length > 0 && (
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

function Reactors({
  message: { jid, reactions },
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
  // In a direct chat, the runtime does not always say who the other person is.
  const other = isPerson(jid) ? jid : null;
  const who = reactions
    .map(({ sender, ...rest }) => ({ ...rest, sender: sender ?? other }))
    .sort((a, b) => Number(b.own) - Number(a.own));
  useEffect(
    () => people.want(reactions.flatMap(({ sender }) => sender ?? other ?? [])),
    [people, reactions, other],
  );
  const count = reactions.length;
  return (
    <Floating role="dialog" label="Quem reagiu" at={at} onClose={onClose}>
      <h4>{count === 1 ? '1 reação' : `${count} reações`}</h4>
      <ul className="reactors">
        {who.map(({ emoji, own, sender }, index) => {
          const line = (
            <>
              <Avatar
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
