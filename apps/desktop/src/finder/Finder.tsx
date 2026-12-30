import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ClipboardEvent, KeyboardEvent, Ref, RefObject } from 'react';
import { describe, initialsOf, partOf, Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { composing } from '../conversation/typing.ts';
import { isTyping } from '../keyboard.ts';
import type { AllChats } from '../list/all.ts';
import { Avatar } from '../list/Avatar.tsx';
import { chatItems, snoozeItems } from '../list/chatItems.ts';
import { Found } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import type { ListModel } from '../list/model.ts';
import { underName } from '../list/rows.ts';
import type { ChatRow } from '../list/rows.ts';
import { formatPhone, hue, listTime } from '../list/text.ts';
import { Muting } from '../muting/Muting.tsx';
import { leaveOpen } from '../motion.ts';
import { useOpening } from '../panel/opening.ts';
import { recordings } from '../recording/all.ts';
import { tinted } from '../tint.tsx';
import { dialsOf } from './dialing.ts';
import type { Dial } from './dialing.ts';
import { besides, chosenIn, fewest, findingOf, withMore } from './finding.ts';
import type { Action, Group, Hit, Most, Row } from './finding.ts';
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
/** A search, as far as it was read, and the message that was opened from it. */
type Search = { query: string; most: Most; key: string; turn: number };

/** It closes at once, and only a picture of it fades. */
const close = (dialog: HTMLDialogElement): void => {
  leaveOpen(dialog, 'finder');
  dialog.close();
};

/** The search over everything, with Ctrl+K or Cmd+K, which also close it, or with `/`. */
export function Finder({
  opener,
  ...props
}: Props & {
  /** Opens it, for a button. */
  opener?: Ref<() => void>;
}) {
  const { model, finder } = props;
  const [open, setOpen] = useState(false);
  /** While its message is the one on screen, the others found with it are a key away. */
  const [last, setLast] = useState<Search | null>(null);
  const [muting, setMuting] = useState<Muted | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const show = useCallback(() => {
    // Over the conversation, the window would stop what is being recorded there.
    if (recordings.live() || document.querySelector('dialog[open]')) return;
    if (last && last.turn === model.opened?.turn) finder.search(last.query);
    else setLast(null);
    setOpen(true);
  }, [last, model, finder]);
  useImperativeHandle(opener, () => show, [show]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const { key, ctrlKey, metaKey, shiftKey, altKey } = event;
      // Shift and Option write the slash on some keyboards.
      const slash =
        key === '/' && !ctrlKey && !metaKey && !isTyping(event.target);
      const together =
        (ctrlKey || metaKey) &&
        key.toLowerCase() === 'k' &&
        !shiftKey &&
        !altKey;
      if (!slash && !together) return;
      event.preventDefault();
      if (event.repeat) return;
      if (together && dialog.current) close(dialog.current);
      else show();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show]);
  return (
    <>
      {open && (
        <Window
          {...props}
          dialog={dialog}
          last={last}
          onLast={setLast}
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
  last,
  onLast,
  onMute,
  onClose,
}: Props & {
  dialog: RefObject<HTMLDialogElement | null>;
  last: Search | null;
  onLast: (last: Search | null) => void;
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
  const [cursor, setCursor] = useState(last?.key ?? null);
  const [most, setMost] = useState(last?.most ?? fewest);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const several = parts.length > 1;
  useEffect(() => {
    dialog.current!.showModal();
    input.current!.focus();
    // What is typed takes the place of the last search.
    input.current!.select();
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
  const dials = dialsOf(
    query,
    parts.map(({ account }) => account.account),
    finder.items,
  );
  const finding = findingOf(finder.items, query, groups, most, dials, several);
  const reading = parts.map((part) => ({
    ...part,
    model: finder.of(part.account.account)!,
  }));
  const rows = finding.sections.flatMap(({ rows }) => rows);
  /** The message that was opened is still to come again. A key now would go on from another one. */
  const returning =
    finding.waiting &&
    cursor !== null &&
    cursor === last?.key &&
    !rows.some(({ key }) => key === cursor) &&
    rows.filter(({ hit }) => hit?.type === 'found').length < most.found;
  const active = returning ? undefined : chosenIn(finding, cursor);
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
  const { open, cancel, asking, problem } = useOpening(
    parts[0]!.account,
    (jid, account) => {
      const { title } = finder.of(account)!.chatOf(jid);
      leave(() => onChat(account, jid, null, title));
    },
  );
  /** The only thing in this window that asks WhatsApp about a number. */
  const dial = ({ key, account, phone }: Dial) => {
    const addresses = [`${phone.slice(1)}@s.whatsapp.net`];
    const by = partOf(parts, { account })!.account;
    void open({ addresses, number: phone }, key, by);
  };
  const search = (text: string) => {
    cancel();
    setCursor(null);
    setMost(fewest);
    onLast(null);
    finder.search(text);
  };
  /** The box has one line, and would join the words of two: a number would lose its end. */
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!/[\r\n]/.test(text.trim())) return;
    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    // React writes it in the box: it would not see what is written there behind its back.
    search(
      value.slice(0, selectionStart ?? 0) +
        text.trim().replace(/\s*[\r\n]\s*/g, ', ') +
        value.slice(selectionEnd ?? 0),
    );
  };
  const choose = (row: Row) => {
    if ('dial' in row) {
      setCursor(row.key);
      return dial(row.dial);
    }
    if ('more' in row) {
      setMost(withMore(most, row.more));
      setCursor(row.next);
      return;
    }
    leave(() => {
      if (!row.hit) return row.action.run();
      const { hit } = row;
      const account = hit.account!;
      if (hit.type === 'chat')
        return onChat(account, hit.chat.jid, null, hit.chat.title);
      const { jid, brief } = hit.found;
      onChat(account, jid, brief.id, finder.of(account)!.chatOf(jid).title);
      const { turn } = model.opened!;
      onLast({ query, most, key: hit.key, turn });
    });
  };
  /** Once more of a kind was asked for, the rest of it comes as it is scrolled. */
  const onScroll = () => {
    const { bottom, height } = results.current!.getBoundingClientRect();
    for (const row of rows) {
      if (!('more' in row) || most[row.more] === fewest[row.more]) continue;
      const { top } = document
        .getElementById(idOf(row))!
        .getBoundingClientRect();
      if (top > bottom + height) continue;
      setMost(withMore(most, row.more));
      if (cursor === row.key) setCursor(row.next);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (ctrlKey || metaKey || altKey || shiftKey) return;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (!returning)
        setCursor(besides(finding, active, key === 'ArrowDown' ? 1 : -1));
    }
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
          onChange={(event) => search(event.target.value)}
          onPaste={onPaste}
          // Enter again is for the same number, and asks nothing more.
          aria-busy={asking !== null}
          onKeyDown={onKeyDown}
        />
        {!several && <Whose part={parts[0]!} />}
      </div>
      <Incomplete parts={reading} onRetry={() => finder.retry()} />
      <div
        ref={results}
        id="finder-rows"
        className="results"
        role="listbox"
        aria-label="Resultados"
        onScroll={onScroll}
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
                aria-busy={asking === row.key}
                onClick={() => choose(row)}
              >
                {row.hit ? (
                  <Result hit={row.hit} parts={reading} />
                ) : 'dial' in row ? (
                  <Dialed
                    dial={row.dial}
                    part={partOf(parts, row.dial)!}
                    several={several}
                    waiting={asking === row.key}
                    problem={problem?.key === row.key ? problem.why : null}
                  />
                ) : 'more' in row ? (
                  <>
                    <Icon name="menu" />
                    <bdi>
                      {row.more === 'chats'
                        ? 'Mais conversas'
                        : 'Mais mensagens'}
                    </bdi>
                  </>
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
      <p className="told" role="status">
        {asking === null ? problem?.why : 'Procurando…'}
      </p>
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

const isOnline = ({ account }: Part): boolean =>
  account.status === 'connected' && !!account.online;

/** A number as it was understood, or, under it, an account to talk to it with. */
function Dialed({
  dial: { phone, added },
  part,
  several,
  waiting,
  problem,
}: {
  dial: Dial;
  part: Part;
  several: boolean;
  waiting: boolean;
  problem: string | null;
}) {
  const { account, color } = part;
  const why =
    problem ?? (isOnline(part) ? null : 'Sem conexão com o WhatsApp.');
  const said = waiting ? 'Procurando…' : (why ?? (added && 'DDD da conta'));
  const before = '+55 '.length;
  const shown = formatPhone(phone);
  return (
    <>
      {several ? (
        <span {...tinted(color, 'tile')} aria-hidden="true">
          {initialsOf(account)}
        </span>
      ) : (
        <span
          className={`avatar tone-${hue(`${phone.slice(1)}@s.whatsapp.net`)}`}
          aria-hidden="true"
        >
          <Icon name="person" />
        </span>
      )}
      <span className="about">
        <bdi className="title">
          {several ? (
            account.name
          ) : added ? (
            <>
              {shown.slice(0, before)}
              <mark>{added}</mark>
              {shown.slice(before + added.length)}
            </>
          ) : (
            shown
          )}
        </bdi>{' '}
        {said && (
          <span className={why && !waiting ? 'under wrong' : 'under'}>
            {said}
          </span>
        )}
      </span>
      {waiting && <Icon name="busy" tone="turning" />}
    </>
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
  const away =
    hit.type === 'chat' &&
    part.snoozes.until(part.account.account, hit.chat) !== null;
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
        {away && <span className="under">Adiada</span>}
        {parts.length > 1 && <Whose part={part} />}
      </span>
    </>
  );
}
