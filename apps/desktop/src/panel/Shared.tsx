import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import { mediaKind } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import type { People } from '../conversation/people.ts';
import { Link } from '../conversation/Text.tsx';
import { Icon } from '../list/icons.tsx';
import { listTime } from '../list/text.ts';
import { Document } from '../media/Document.tsx';
import { duration, inPlace } from '../media/look.ts';
import { SharedScene } from '../media/Media.tsx';
import { Thumbnail, useScene } from '../media/scene.tsx';
import { Author, Frame, authorOf } from './Frame.tsx';
import { SharedMessages, linksOf } from './shared.ts';
import type { SharedKind } from './shared.ts';

export const sharedName = 'Mídia, links e docs';

const tabs: readonly { kind: SharedKind; name: string; none: string }[] = [
  { kind: 'media', name: 'Mídia', none: 'Nenhuma foto ou vídeo.' },
  { kind: 'documents', name: 'Documentos', none: 'Nenhum documento.' },
  { kind: 'links', name: 'Links', none: 'Nenhum link.' },
];
type Tab = (typeof tabs)[number];

type Props = {
  account: AccountView;
  whose: Named | null;
  people: People;
  jid: string;
  title: string;
  history: History;
  shown: boolean;
  onOpen: (messageId: string) => void;
};

/** What was sent in a chat, by kind, as in WhatsApp Web. */
export function Shared({
  onBack,
  onClose,
  ...props
}: Props & { onBack: () => void; onClose: () => void }) {
  const [tab, setTab] = useState(tabs[0]!);
  return (
    <Frame
      name={sharedName}
      whose={props.whose}
      onBack={onBack}
      onClose={onClose}
    >
      <div className="tabs" role="tablist" aria-label={sharedName}>
        {tabs.map((one) => (
          <button
            key={one.kind}
            type="button"
            role="tab"
            aria-selected={one === tab}
            onClick={() => setTab(one)}
          >
            {one.name}
          </button>
        ))}
      </div>
      <Pages key={tab.kind} tab={tab} {...props} />
    </Frame>
  );
}

/** Changes when a message arrives, is deleted or is edited, and not with each tick. */
const signOf = (messages: readonly Message[]): string =>
  `${messages[0]?.key} ${messages.filter(({ deletion, edited }) => deletion || edited).length}`;

function Pages({
  tab: { kind, name, none },
  account: { account, status },
  people,
  jid,
  title,
  history,
  shown,
  onOpen,
}: Props & { tab: Tab }) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const [shared] = useState(() => new SharedMessages(call, account, jid, kind));
  const { messages, state, problem } = useSyncExternalStore(
    shared.subscribe,
    shared.snapshot,
  );
  const connected = status === 'connected';
  const sign = useSyncExternalStore(history.subscribe, () =>
    signOf(history.snapshot().messages),
  );
  useEffect(() => {
    if (!connected) return;
    shared.refresh();
    return shared.stop;
  }, [shared, connected, sign]);
  useEffect(
    () =>
      people.want(
        messages.flatMap(({ participant }) =>
          participant ? [participant] : [],
        ),
      ),
    [people, messages],
  );
  const now = new Date();
  const author = (message: Message) => (
    <button
      type="button"
      className="from"
      aria-label="Ver na conversa"
      title="Ver na conversa"
      onClick={() => onOpen(message.id!)}
    >
      <Author message={message} people={people} title={title} now={now} />
    </button>
  );
  return (
    <SharedScene
      account={account}
      history={history}
      connected={connected}
      shown={shown}
      messages={messages}
      onGo={onOpen}
    >
      <div
        className="body"
        role="tabpanel"
        aria-label={name}
        onScroll={({
          currentTarget: { scrollHeight, scrollTop, clientHeight },
        }) => {
          if (scrollHeight - scrollTop - clientHeight < clientHeight)
            shared.more();
        }}
      >
        <Months messages={messages.filter(({ id }) => id !== null)}>
          {(group) =>
            kind === 'media' ? (
              <div className="stills">
                {group.map((message) => (
                  <Still
                    key={message.key}
                    message={message}
                    from={`${authorOf(message, people, title)}, ${listTime(message.timestamp, now)}`}
                  />
                ))}
              </div>
            ) : (
              <ul>
                {group.map((message) =>
                  kind === 'documents'
                    ? inPlace(message) === 'document' && (
                        <li key={message.key}>
                          <Document message={message} />
                          {author(message)}
                        </li>
                      )
                    : linksOf(message).map((link) => (
                        <li key={`${message.key} ${link}`}>
                          <p dir="ltr">
                            <Link text={link} />
                          </p>
                          {author(message)}
                        </li>
                      )),
                )}
              </ul>
            )
          }
        </Months>
        <p className="note" role="status">
          {!connected
            ? 'Aguardando a conexão da conta'
            : state === 'reading'
              ? 'Carregando…'
              : state === 'failed'
                ? problem
                : !messages.length && none}
        </p>
        {connected && state === 'failed' && (
          <button type="button" className="again" onClick={shared.refresh}>
            Tentar de novo
          </button>
        )}
      </div>
    </SharedScene>
  );
}

function Months({
  messages,
  children,
}: {
  messages: readonly Message[];
  children: (group: readonly Message[]) => ReactNode;
}) {
  const months: { name: string; group: Message[] }[] = [];
  for (const message of messages) {
    const name = message.timestamp
      ? new Date(message.timestamp * 1000).toLocaleDateString('pt-BR', {
          month: 'long',
          year: 'numeric',
        })
      : 'Sem data';
    const last = months.at(-1);
    if (last?.name === name) last.group.push(message);
    else months.push({ name, group: [message] });
  }
  return months.map(({ name, group }) => (
    <section key={group[0]!.key} className="month">
      <h3>{name}</h3>
      {children(group)}
    </section>
  ));
}

/** Only the few pixels that came with the message. The file comes when it is opened. */
function Still({ message, from }: { message: Message; from: string }) {
  const { open } = useScene();
  const shows = inPlace(message);
  if (shows !== 'photo' && shows !== 'video') return null;
  const { thumbnail, seconds, animated } = message.media!;
  const length = animated ? 'GIF' : seconds !== null && duration(seconds);
  return (
    <button
      type="button"
      className="still"
      aria-label={`${mediaKind(message.contentType)![1]} de ${from}`}
      onClick={() => open(message)}
    >
      {thumbnail ? (
        <Thumbnail base64={thumbnail} />
      ) : (
        <Icon name={shows === 'photo' ? 'image' : 'video'} />
      )}
      {shows === 'video' && (
        <span className="size">
          <Icon name="play" /> {length}
        </span>
      )}
    </button>
  );
}
