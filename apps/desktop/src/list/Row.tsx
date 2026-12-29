import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Part } from '../account.tsx';
import { tickOf } from '../conversation/people.ts';
import { recordings } from '../recording/all.ts';
import { backAt } from '../snoozing/times.ts';
import { unreadText } from '../unread.ts';
import type { Unread } from '../unread.ts';
import { Avatar } from './Avatar.tsx';
import { Found, Spans } from './Found.tsx';
import { Files, Sign } from './Signs.tsx';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { Opened } from './opened.ts';
import type { Found as FoundRow } from './results.ts';
import { isOpen } from './opened.ts';
import type { ChatRow } from './rows.ts';
import { listTime, oneLine } from './text.ts';
import { Wait } from './Wait.tsx';

/** Without a name, the identifier is only in the hint: it tells two of them apart. */
function Title({
  jid,
  title,
  named,
}: {
  jid: string;
  title: string;
  named: boolean;
}) {
  return named ? (
    <bdi className="title">{title}</bdi>
  ) : (
    <bdi className="title unnamed" title={jid}>
      {title}
    </bdi>
  );
}

/** One is sent, two are delivered, two in color are read. */
function Tick({ status }: { status: number | null }) {
  const known: Record<number, [IconName, string, string?]> = {
    0: ['alert', 'Não enviada', 'bad'],
    1: ['clock', 'Enviando'],
    2: ['sent', 'Enviada'],
    3: ['delivered', 'Entregue'],
  };
  if (status === null || status < 0) return null;
  const [name, label, tone = ''] = known[status] ?? [
    'delivered',
    'Lida',
    'read',
  ];
  return <Icon name={name} label={label} tone={tone} />;
}

/** How many messages are unread, or only that some are. */
function UnreadMark({ messages }: { messages: Unread | null }) {
  if (!messages)
    return <span className="mark" role="img" aria-label="Não lida" />;
  const { count, more } = messages;
  const words = count > 1 || more ? 'mensagens não lidas' : 'mensagem não lida';
  return (
    <span
      className="mark counted"
      role="img"
      aria-label={`${count}${more ? ' ou mais' : ''} ${words}`}
    >
      {unreadText(messages)}
    </span>
  );
}

export function Chat({
  chat,
  part: { account, model, writing, shipping, mutes, snoozes },
  actions,
  reached,
  held,
  number,
  opened,
  waiting,
  whose,
}: {
  chat: ChatRow;
  part: Part;
  /** In place of the time, under the mouse or when the arrows reach the row. */
  actions: ReactNode;
  reached: boolean;
  /** One of them has a menu open, so they stay. */
  held: boolean;
  /** What opens it, in place of the time, while its key is held. */
  number: string | null;
  /** The chat on screen, when it is of the same account. */
  opened: Opened | null;
  /** The person waits for an answer. */
  waiting: boolean;
  /** The account, in a list of several: on a line of its own, which then has the marks too. */
  whose: ReactNode;
}) {
  const { jid, title, named } = chat;
  const line = model.previewOf(chat);
  const left = useSyncExternalStore(writing.subscribe, () =>
    writing.left(chat.jids),
  );
  const muted = useSyncExternalStore(mutes.subscribe, () =>
    mutes.has(account.account, chat.jids),
  );
  const until = useSyncExternalStore(snoozes.subscribe, () =>
    snoozes.until(account.account, chat),
  );
  const back = useSyncExternalStore(
    snoozes.subscribe,
    () => snoozes.back(account.account, chat) !== null,
  );
  const recorded = useSyncExternalStore(recordings.subscribe, () =>
    recordings.waits(account.account, chat.jids),
  );
  const refused = useSyncExternalStore(shipping.subscribe, () =>
    shipping.refusedVoice(chat.jids),
  );
  // The open chat shows its own text box.
  const open = isOpen(chat, opened);
  const draft = open ? null : left;
  const unread = chat.unread === true;
  const marks = (waiting ||
    until !== null ||
    back ||
    line.files ||
    line.agent ||
    chat.pinnedAt !== null ||
    muted ||
    unread) && (
    <span className="marks">
      {waiting && <Wait since={chat.saidAt!} />}
      {until !== null && <Sign icon="clock" label="Adiada" tone="snoozed" />}
      {back && <Sign icon="clock" label="De volta" tone="returned" />}
      {line.files && <Files files={line.files} />}
      {line.agent && <Sign icon="agent" label="Enviada por um agente" />}
      {chat.pinnedAt !== null && <Sign icon="pin" label="Fixada" />}
      {muted && <Sign icon="muted" label="Silenciada" />}
      {unread && <UnreadMark messages={chat.unreadMessages} />}
    </span>
  );
  return (
    <>
      <Avatar account={account.account} jid={jid} name={named ? title : null} />
      <span className="first-line">
        <Title jid={jid} title={title} named={named} />
        <span
          className={[
            'when',
            reached && 'reached',
            held && 'held',
            number && 'numbered',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {number && <kbd aria-hidden="true">{number}</kbd>}
          {actions}
          <time>
            {until === null
              ? listTime(chat.shownAt, model.now)
              : backAt(new Date(until), model.now)}
          </time>
        </span>
      </span>
      <span className="said">
        {(recorded || refused) && !open ? (
          <span className="preview">
            <span>
              <span className={refused ? 'draft bad' : 'draft'}>
                {refused ? 'Não enviada:' : 'Rascunho:'}
              </span>{' '}
              <Icon name="audio" />
              <bdi>Áudio</bdi>
            </span>
          </span>
        ) : draft ? (
          <span className="preview">
            <span>
              <span className={draft.refused ? 'draft bad' : 'draft'}>
                {draft.refused ? 'Não enviada:' : 'Rascunho:'}
              </span>{' '}
              <bdi>{oneLine(draft.text)}</bdi>
            </span>
          </span>
        ) : (
          <span className={line.note ? 'preview note-text' : 'preview'}>
            <span>
              <Tick status={tickOf(line.status, jid, account.readReceipts)} />
              {line.icon && <Icon name={line.icon} />}
              <bdi>
                <Spans spans={line.text} />
              </bdi>
            </span>
          </span>
        )}
        {!whose && marks}
      </span>
      {whose && (
        <span className="last-line">
          {whose}
          {marks}
        </span>
      )}
    </>
  );
}

export function FoundMessage({
  found,
  part: { account, model },
}: {
  found: FoundRow;
  part: Part;
}) {
  const { jid, brief, text, query } = found;
  const { title, named, archived } = model.chatOf(jid);
  return (
    <>
      <Avatar account={account.account} jid={jid} name={named ? title : null} />
      <Title jid={jid} title={title} named={named} />
      <time>{listTime(brief.timestamp, model.now)}</time>
      <Found
        brief={brief}
        text={text}
        query={query}
        name={model.people.mentioned}
        author={model.authorOf(found)}
      />
      {archived && (
        <span className="filed">
          <Icon name="archive" /> arquivada
        </span>
      )}
    </>
  );
}
