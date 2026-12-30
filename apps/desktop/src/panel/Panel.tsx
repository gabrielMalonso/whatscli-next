import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Named, Part } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import type { Doing } from '../actions/doing.ts';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import type { People } from '../conversation/people.ts';
import { composing } from '../conversation/typing.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Found } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import type { Brief } from '../list/previews.ts';
import { ownJid } from '../list/pictures.ts';
import { foundKey } from '../list/results.ts';
import { unnamed } from '../list/text.ts';
import type { Savable } from '../saving/SavingContact.tsx';
import { Details } from './Details.tsx';
import { Author, Frame, Hint } from './Frame.tsx';
import { Person } from './Person.tsx';
import { someoneOf } from './someone.ts';
import { Shared } from './Shared.tsx';
import type { SharedKind } from './shared.ts';
import { ChatSearch } from './search.ts';
import './panel.css';

/** Or who wrote a message. */
export type PanelKind =
  'details' | 'search' | { shared: SharedKind } | { person: string };

type Props = {
  part: Part;
  account: AccountView;
  /** Says the account, when others are in the same list. */
  whose: Named | null;
  people: People;
  doing: Doing;
  jid: string;
  title: string;
  history: History;
  /** Whether the conversation is on screen. */
  shown: boolean;
  onKind: (kind: PanelKind) => void;
  onClose: () => void;
  /** Goes to a message of this conversation. */
  onOpen: (messageId: string) => void;
  /** Goes to another chat of the account. */
  onChat: (jid: string) => void;
  /** Opens the window that saves someone in the contacts, or changes them. */
  onSave: (person: Savable) => void;
};

/** Beside the conversation, or over it when there is no room. Only the buttons of its details act. */
export function Panel({ kind, ...props }: Props & { kind: PanelKind }) {
  const { onClose, people } = props;
  useSyncExternalStore(people.subscribe, people.snapshot);
  useEffect(() => {
    // After whoever has a use for the key: the text box, the list, a menu.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (composing(event)) return;
      if (document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (kind === 'details')
    return (
      <Details
        {...props}
        onSearch={() => props.onKind('search')}
        onShared={(shared) => props.onKind({ shared })}
      />
    );
  if (kind === 'search') return <Search {...props} />;
  if ('shared' in kind)
    return (
      <Shared
        {...props}
        first={kind.shared}
        onBack={() => props.onKind('details')}
      />
    );
  return (
    <Person
      key={kind.person}
      {...props}
      someone={someoneOf(people, kind.person)}
    />
  );
}

function Search({
  account,
  whose,
  people,
  jid,
  title,
  onClose,
  onOpen,
}: Props) {
  const [search] = useState(() => new ChatSearch(call, account.account, jid));
  const { typed, query, hits, state, problem } = useSyncExternalStore(
    search.subscribe,
    search.snapshot,
  );
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current!.focus(), []);
  useEffect(
    () =>
      people.want(
        hits.flatMap(({ brief: { participant, mentions } }) => [
          ...(participant ? [participant] : []),
          ...mentions,
        ]),
      ),
    [people, hits],
  );
  const now = new Date();
  const pictureOf = ({ fromMe, participant }: Brief) => {
    if (fromMe) return { jid: ownJid(account.account), name: 'Você' };
    if (participant)
      return { jid: participant, name: people.known(participant) };
    return { jid, name: title === unnamed(jid) ? null : title };
  };
  return (
    <Frame name="Buscar na conversa" whose={whose} onClose={onClose}>
      <div className="search">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="searchbox"
          aria-label="Buscar nesta conversa"
          placeholder="Buscar"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => search.write(event.target.value)}
        />
        {typed && (
          <button
            type="button"
            className="only-icon"
            aria-label="Limpar busca"
            onClick={() => {
              search.write('');
              input.current!.focus();
            }}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
      <div
        className="body"
        onScroll={({
          currentTarget: { scrollHeight, scrollTop, clientHeight },
        }) => {
          if (
            state === 'more' &&
            scrollHeight - scrollTop - clientHeight < clientHeight
          )
            search.more();
        }}
      >
        <ol className="found">
          {hits.map((found) => (
            <li key={foundKey(found)}>
              <button
                type="button"
                className="hit"
                onClick={() => onOpen(found.brief.id)}
              >
                <Avatar {...pictureOf(found.brief)} account={account.account} />
                <span className="who">
                  <Author
                    message={found.brief}
                    people={people}
                    title={title}
                    now={now}
                  />
                  <Found {...found} name={people.mentioned} />
                </span>
              </button>
            </li>
          ))}
        </ol>
        <Hint icon={state === 'done' && !hits.length && 'search'}>
          {!query
            ? 'Os acentos contam'
            : state === 'reading'
              ? 'Buscando…'
              : state === 'failed'
                ? problem
                : !hits.length && `Nada para “${query}”`}
        </Hint>
        {state === 'failed' && (
          <button type="button" className="again" onClick={search.more}>
            Tentar de novo
          </button>
        )}
      </div>
    </Frame>
  );
}
