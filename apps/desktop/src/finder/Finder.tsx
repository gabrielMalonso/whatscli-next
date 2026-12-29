import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { describe, partOf, Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { composing } from '../conversation/typing.ts';
import type { AllChats } from '../list/all.ts';
import { Avatar } from '../list/Avatar.tsx';
import { chatItems, snoozeItems } from '../list/chatItems.ts';
import { Found } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import type { ListModel } from '../list/model.ts';
import { underName } from '../list/rows.ts';
import type { ChatRow } from '../list/rows.ts';
import { listTime } from '../list/text.ts';
import { Muting } from '../muting/Muting.tsx';
import { leaveOpen } from '../motion.ts';
import { recordings } from '../recording/all.ts';
import { tinted } from '../tint.tsx';
import { besides, chosenIn, findingOf } from './finding.ts';
import type { Action, Group, Hit, Row } from './finding.ts';
import './finder.css';

type Props = {
  /** The accounts on screen. Nothing is looked for in another one. */
  parts: readonly Part[];
  /** The list on screen, whose open chat the actions are of. */
  model: ListModel | AllChats;
  /** Reads for this window alone. */
  finder: AllChats;
  /** The other lists that there are. */
  places: readonly Action[];
  onChat: (account: string, ...chat: Parameters<ListModel['openChat']>) => void;
  /** Brings the list to the screen, with the keyboard. Null when there is none. */
  onList: (() => void) | null;
};
type Muted = { chat: ChatRow; part: Part };

/** It closes at once, and only a picture of it fades. */
const close = (dialog: HTMLDialogElement): void => {
  leaveOpen(dialog, 'finder');
  dialog.close();
};

/** The search over everything, with Ctrl+K or Cmd+K, which also close it. */
export function Finder(props: Props) {
  const [open, setOpen] = useState(false);
  const [muting, setMuting] = useState<Muted | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'k' ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      // Over the conversation, the window would stop what is being recorded there.
      if (event.repeat || recordings.live()) return;
      if (dialog.current) close(dialog.current);
      else if (!document.querySelector('dialog[open]')) setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {open && (
        <Window
          {...props}
          dialog={dialog}
          onMute={setMuting}
          onClose={() => setOpen(false)}
        />
      )}
      {muting && <Muting {...muting} onClose={() => setMuting(null)} />}
    </>
  );
}

function Window({
  parts,
  model,
  finder,
  places,
  onChat,
  onList,
  dialog,
  onMute,
  onClose,
}: Props & {
  dialog: RefObject<HTMLDialogElement | null>;
  onMute: (muted: Muted) => void;
  onClose: () => void;
}) {
  useSyncExternalStore(finder.subscribe, finder.snapshot);
  // An action says what it would do now.
  useSyncExternalStore(model.subscribe, model.snapshot);
  const { opened } = model;
  const part = partOf(parts, opened);
  const jid = opened?.jid;
  const own = part && finder.of(part.account.account);
  const chat = jid && (part?.model.rowOf(jid) ?? own?.rowOf(jid));
  // Before the next one, which looks for nothing until this list reads.
  useEffect(() => finder.show(), [finder]);
  useEffect(() => {
    if (jid && !chat) own?.seek(jid);
  }, [own, jid, chat]);
  useSyncExternalStore(
    parts[0]!.mutes.subscribe,
    () => !!part && !!chat && part.mutes.has(part.account.account, chat.jids),
  );
  const [cursor, setCursor] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const several = parts.length > 1;
  useEffect(() => {
    dialog.current!.showModal();
    input.current!.focus();
  }, [dialog]);

  const { query } = finder;
  const groups: Group[] = [
    ...(opened && part
      ? [
          {
            key: 'chat',
            name: `Ações em ${chat ? chat.title : opened.title}`,
            chat: chat ? chat.title : opened.title,
            waiting: !chat && !!own?.seeking,
            actions: chat
              ? chatItems(
                  chat,
                  part,
                  () => onMute({ chat, part }),
                  snoozeItems(chat, part, true),
                ).filter((item) => 'icon' in item)
              : [],
          },
        ]
      : []),
    {
      key: 'places',
      name: 'Ir para',
      actions: [
        ...(onList
          ? [
              {
                icon: 'star' as const,
                label: 'Mensagens favoritas',
                run: () => {
                  model.showStarred();
                  onList();
                },
              },
            ]
          : []),
        ...places,
      ],
    },
  ];
  const finding = findingOf(finder.items, query, groups);
  const reading = parts.map((part) => ({
    ...part,
    model: finder.of(part.account.account)!,
  }));
  const active = chosenIn(finding, cursor);
  const rows = finding.sections.flatMap(({ rows }) => rows);
  const idOf = (row: Row) => `finder-${rows.indexOf(row)}`;
  const [first, end] = finding.messages;
  useEffect(() => {
    if (end) finder.look(first, end);
  }, [finder, finder.items, first, end]);
  const activeKey = active?.key;
  useEffect(() => {
    dialog
      .current!.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [dialog, activeKey]);

  /** The keyboard goes back to where it was, and from there to what was chosen. */
  const leave = (then: () => void) => {
    if (!dialog.current!.open) return;
    close(dialog.current!);
    then();
  };
  const choose = (row: Row) =>
    leave(() => {
      if (!row.hit) return row.action.run();
      const { hit } = row;
      const account = hit.account!;
      if (hit.type === 'chat')
        return onChat(account, hit.chat.jid, null, hit.chat.title);
      const { jid, brief } = hit.found;
      onChat(account, jid, brief.id, finder.of(account)!.chatOf(jid).title);
    });
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (ctrlKey || metaKey || altKey || shiftKey) return;
    if (key === 'ArrowDown' || key === 'ArrowUp')
      setCursor(besides(finding, active, key === 'ArrowDown' ? 1 : -1));
    // Held since something else, it is not for this window.
    else if (key === 'Enter') {
      if (active && !event.repeat) choose(active);
    } else return;
    event.preventDefault();
  };
  return (
    <dialog
      ref={dialog}
      className="finder"
      aria-label="Buscar conversas, mensagens e ações"
      // Esc.
      onCancel={(event) => leaveOpen(event.currentTarget, 'finder')}
      onClose={onClose}
      // Around it, where only what is behind the window is.
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        // Or the click takes the keyboard from what it goes back to.
        event.preventDefault();
        close(event.currentTarget);
      }}
    >
      <div className="search">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Buscar conversas, mensagens e ações"
          aria-controls="finder-rows"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active && idOf(active)}
          placeholder="Buscar"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setCursor(null);
            finder.search(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
        {!several && <Whose part={parts[0]!} />}
      </div>
      <Incomplete parts={reading} onRetry={() => finder.retry()} />
      <div
        id="finder-rows"
        className="results"
        role="listbox"
        aria-label="Resultados"
        // The box keeps the keyboard.
        onMouseDown={(event) => event.preventDefault()}
      >
        {finding.sections.map(({ key, name, rows, note }) => (
          <div
            key={key}
            {...(key === 'chat' && part ? tinted(part.color) : null)}
            role="group"
            aria-label={name}
          >
            <h3 aria-hidden="true">
              <bdi>{name}</bdi>
              {key === 'chat' && several && part && <Whose part={part} />}
            </h3>
            {rows.map((row) => (
              <div
                key={row.key}
                id={idOf(row)}
                className="result"
                role="option"
                aria-selected={row.key === active?.key}
                onClick={() => choose(row)}
              >
                {row.hit ? (
                  <Result hit={row.hit} parts={reading} />
                ) : (
                  <>
                    <Icon name={row.action.icon} />
                    <bdi>{row.action.label}</bdi>
                  </>
                )}
              </div>
            ))}
            {note && <p className="none">{note}</p>}
          </div>
        ))}
        {!finding.sections.length && <p className="none">Nada encontrado</p>}
      </div>
      {finding.more && onList && (
        <footer>
          <span role="status">Há mais</span>
          <button
            type="button"
            aria-label="Ver todos os resultados na lista"
            title="Ver todos os resultados na lista"
            onClick={() =>
              leave(() => {
                model.search(query);
                onList();
              })
            }
          >
            Ver todos
          </button>
        </footer>
      )}
    </dialog>
  );
}

/** The accounts whose results can be missing or late. The whole reason is in the hint. */
function Incomplete({
  parts,
  onRetry,
}: {
  parts: readonly Part[];
  onRetry: () => void;
}) {
  const lines = parts.flatMap(({ account, called, model: { problem } }) =>
    !account.online
      ? [{ account, called, what: describe(account)[0], why: account.reason }]
      : problem
        ? [{ account, called, what: 'A busca falhou', why: problem }]
        : [],
  );
  if (!lines.length) return null;
  return (
    <div className="incomplete" role="status">
      <Icon name="alert" />
      <ul>
        {lines.map(({ account, called, what, why }) => (
          <li key={account.account} title={why ?? undefined}>
            {parts.length > 1 ? `${called}: ${what}` : what}
          </li>
        ))}
      </ul>
      {lines.some(({ account }) => account.online) && (
        <button type="button" onClick={onRetry}>
          Tentar de novo
        </button>
      )}
    </div>
  );
}

/** A chat, or a message with its chat. */
function Result({ hit, parts }: { hit: Hit; parts: readonly Part[] }) {
  const part = partOf(parts, hit);
  if (!part) return null;
  const { model } = part;
  const jid = hit.type === 'chat' ? hit.chat.jid : hit.found.jid;
  const { title, named, archived } =
    hit.type === 'chat' ? hit.chat : model.chatOf(jid);
  const time =
    hit.type === 'chat' ? hit.chat.shownAt : hit.found.brief.timestamp;
  return (
    <>
      <Avatar
        account={part.account.account}
        jid={jid}
        name={named ? title : null}
      />
      <span className="about">
        <bdi className={named ? 'title' : 'title unnamed'}>{title}</bdi>{' '}
        {hit.type === 'chat' ? (
          <span className="under">{underName(hit.chat)}</span>
        ) : (
          <Found {...hit.found} name={model.people.mentioned} />
        )}
      </span>
      <span className="where">
        <time>{listTime(time, model.now)}</time>
        {archived && <span className="under">Arquivada</span>}
        {parts.length > 1 && <Whose part={part} />}
      </span>
    </>
  );
}
