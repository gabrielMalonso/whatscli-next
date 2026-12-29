import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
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
import type { IconName } from '../list/icons.tsx';
import { firstName, hue, listTime } from '../list/text.ts';
import { Document } from '../media/Document.tsx';
import { duration, inPlace } from '../media/look.ts';
import { SharedScene } from '../media/Media.tsx';
import { Thumbnail, useScene } from '../media/scene.tsx';
import { Frame, Hint, authorOf } from './Frame.tsx';
import { SharedMessages, carries, linksOf, touched } from './shared.ts';
import type { SharedKind } from './shared.ts';

export const sharedName = 'Mídia, links e docs';

const tabs: readonly {
  kind: SharedKind;
  icon: IconName;
  name: string;
  none: string;
}[] = [
  {
    kind: 'media',
    icon: 'image',
    name: 'Mídia',
    none: 'Nenhuma foto ou vídeo',
  },
  { kind: 'documents', icon: 'file', name: 'Docs', none: 'Nenhum documento' },
  { kind: 'links', icon: 'out', name: 'Links', none: 'Nenhum link' },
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
            <Icon name={one.icon} /> {one.name}
          </button>
        ))}
      </div>
      <Pages key={tab.kind} tab={tab} {...props} />
    </Frame>
  );
}

function Pages({
  tab: { kind, icon, name, none },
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
  const body = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!connected) return;
    shared.refresh();
    let before = history.snapshot();
    const unsubscribe = history.subscribe(() => {
      const after = history.snapshot();
      const what =
        before.loaded && before.messages !== after.messages
          ? touched(before.messages, after.messages, kind)
          : null;
      before = after;
      if (what === 'all') shared.refresh();
      else if (what === 'top') shared.arrived();
    });
    return () => {
      unsubscribe();
      shared.stop();
    };
  }, [shared, connected, history, kind]);
  // Made again after each page: one that did not fill the panel moves nothing.
  useEffect(() => {
    if (state !== 'more') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)!.isIntersecting) shared.more();
      },
      { root: body.current, rootMargin: '0px 0px 100%' },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [shared, state, messages]);
  useEffect(
    () =>
      people.want(
        messages.flatMap(({ participant }) =>
          participant ? [participant] : [],
        ),
      ),
    [people, messages],
  );
  const found = messages.filter((message) => carries(message, kind));
  const now = new Date();
  const sent = (message: Message) =>
    [
      firstName(authorOf(message, people, title)),
      listTime(message.timestamp, now),
    ]
      .filter(Boolean)
      .join(' · ');
  const go = (message: Message) => (
    <button
      type="button"
      className="only-icon to-message"
      aria-label="Ver na conversa"
      title="Ver na conversa"
      onClick={() => onOpen(message.id!)}
    >
      <Icon name="chat" />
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
      <div ref={body} className="body" role="tabpanel" aria-label={name}>
        <Months messages={found}>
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
                  kind === 'documents' ? (
                    <li key={message.key}>
                      <Document message={message} about={sent(message)} />
                      {go(message)}
                    </li>
                  ) : (
                    linksOf(message).map((link) => (
                      <li key={`${message.key} ${link}`}>
                        <Site link={link} />
                        <span className="who">
                          <span className="whole" dir="ltr">
                            <Link text={link} />
                          </span>
                          <small>{sent(message)}</small>
                        </span>
                        {go(message)}
                      </li>
                    ))
                  ),
                )}
              </ul>
            )
          }
        </Months>
        <div ref={end} />
        <Hint icon={connected && state === 'done' && !found.length && icon}>
          {!connected
            ? 'Aguardando a conexão da conta'
            : state === 'reading'
              ? 'Carregando…'
              : state === 'failed'
                ? problem
                : state === 'done' && !found.length && none}
        </Hint>
        {connected && state === 'failed' && (
          <button type="button" className="again" onClick={shared.refresh}>
            Tentar de novo
          </button>
        )}
      </div>
    </SharedScene>
  );
}

/** The first letter of where a link goes. */
function Site({ link }: { link: string }) {
  const { hostname } = new URL(link);
  const site = hostname.replace(/^www\./, '');
  return (
    <span className={`avatar tone-${hue(site)}`} aria-hidden="true">
      {site.charAt(0).toUpperCase()}
    </span>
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
  const video = inPlace(message) === 'video';
  const { thumbnail, seconds, animated } = message.media!;
  const length = animated ? 'GIF' : seconds !== null && duration(seconds);
  return (
    <button
      type="button"
      className="still"
      data-photo={message.key}
      aria-label={`${mediaKind(message.contentType)![1]} de ${from}`}
      // Now, so that a video has its player while the click lasts.
      onClick={() => flushSync(() => open(message))}
    >
      {thumbnail ? (
        <Thumbnail base64={thumbnail} />
      ) : (
        <Icon name={video ? 'video' : 'image'} />
      )}
      {video && (
        <span className="size">
          <Icon name="play" /> {length}
        </span>
      )}
    </button>
  );
}
