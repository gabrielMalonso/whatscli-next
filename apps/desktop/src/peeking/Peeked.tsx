import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { Part } from '../account.tsx';
import {
  clock,
  goneText,
  itemsOf,
  kindOf,
  mediaKind,
  onceNotice,
} from '../conversation/message.ts';
import { namesOf } from '../conversation/contacts.ts';
import type { Message, Sender } from '../conversation/message.ts';
import type { People } from '../conversation/people.ts';
import { originals } from '../conversation/quoted.ts';
import { QuoteBox } from '../conversation/Row.tsx';
import { PeopleContext, Text } from '../conversation/Text.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import type { Item } from '../list/model.ts';
import { hue, oneLine } from '../list/text.ts';
import { Card } from '../media/Card.tsx';
import { duration, inPlace, levelsOf, ratioOf } from '../media/look.ts';
import { Ribbon } from '../media/Ribbon.tsx';
import { openFiles, Thumbnail } from '../media/scene.tsx';
import { transcripts } from '../media/Transcript.tsx';
import { leave } from '../motion.ts';
import { Speaker } from '../stickers/Speaker.tsx';
import { Tint } from '../tint.tsx';
import type { Glance } from './glances.ts';
import type { By } from './peek.ts';
import './peeked.css';

type ChatItem = Extract<Item, { type: 'chat' }>;

const Line = ({
  icon,
  words,
  sound = false,
}: {
  icon: IconName;
  words: string;
  sound?: boolean;
}) => (
  <span className="aside">
    <Icon name={icon} /> {words}
    {sound && (
      <>
        {' '}
        <Icon name="sound" label="Com som" />
      </>
    )}
  </span>
);

/** The photo itself when the app has it already, or else the few pixels that came with it. */
function Picture({ account, message }: { account: string; message: Message }) {
  const kind = inPlace(message);
  const { key, media } = message;
  const [broken, setBroken] = useState<string | null>(null);
  const url = kind === 'video' ? null : openFiles.here(account, key);
  const { thumbnail, seconds } = media!;
  const style = { '--ratio': ratioOf(media!) } as CSSProperties;
  return (
    <span className={kind === 'sticker' ? 'sticker' : 'photo'} style={style}>
      {url && url !== broken ? (
        <img
          src={url}
          alt=""
          draggable={false}
          onError={() => setBroken(url)}
        />
      ) : (
        thumbnail && <Thumbnail base64={thumbnail} />
      )}
      {media!.sound && <Speaker />}
      {kind === 'video' && (
        <span className="film">
          <Icon name="play" />
          {seconds !== null && duration(seconds)}
        </span>
      )}
    </span>
  );
}

function Sound({ account, message }: { account: string; message: Message }) {
  const { voice, seconds, waveform } = message.media!;
  const [levels] = useState(() => levelsOf(waveform));
  const words = transcripts.get(account, message);
  return (
    <>
      <span
        className={voice && message.heard === false ? 'sound unheard' : 'sound'}
      >
        <Icon name={voice ? 'audio' : 'song'} label="Áudio" />
        <Ribbon levels={levels} />
        {seconds !== null && <span>{duration(seconds)}</span>}
      </span>
      {words?.state === 'ready' && (
        <span className="text">{words.said.text}</span>
      )}
    </>
  );
}

/** What a message has besides its text. Nothing here answers a click or brings a file. */
function Carried({ account, message }: { account: string; message: Message }) {
  const { card, media, contentType, contacts } = message;
  if (card) {
    const { kind } = card;
    return kind === 'poll' ? (
      <>
        <strong>{card.question}</strong>
        <ul>
          {card.options.map((option, index) => (
            <li key={index}>{option}</li>
          ))}
        </ul>
      </>
    ) : (
      <span className="linked">
        {card.thumbnail && <Thumbnail base64={card.thumbnail} />}
        <strong>{card.title}</strong>
        <span className="size">{card.end}</span>
        {kind === 'place' && card.caption && (
          <Text text={card.caption} mentions={message.mentions} />
        )}
      </span>
    );
  }
  const kind = mediaKind(contentType);
  if (!kind) return null;
  const shows = inPlace(message);
  if (shows === 'document') return <Card media={media!} />;
  if (shows === 'audio') return <Sound account={account} message={message} />;
  // A sticker brings no pixels of its own.
  if (
    shows &&
    (shows !== 'sticker' ||
      media!.thumbnail ||
      openFiles.here(account, message.key))
  )
    return <Picture account={account} message={message} />;
  const [icon, label] = kind;
  return (
    <Line
      icon={icon}
      words={oneLine(media?.fileName ?? '') || namesOf(contacts) || label}
      sound={media?.sound ?? false}
    />
  );
}

function Said({ account, message }: { account: string; message: Message }) {
  if (message.deletion)
    return <Line icon="blocked" words={goneText(message.deletion)} />;
  if (message.viewOnce) {
    const kind = mediaKind(message.contentType);
    return kind ? (
      <Line icon={kind[0]} words={onceNotice} />
    ) : (
      <span className="aside">{onceNotice}</span>
    );
  }
  if (kindOf(message) === 'waiting')
    return <Line icon="clock" words="Aguardando esta mensagem" />;
  const { text, mentions, card, contentType } = message;
  if (!text && !card && !mediaKind(contentType))
    return <span className="aside">Abra no celular para ver</span>;
  return (
    <>
      <Carried account={account} message={message} />
      {text && <Text text={text} mentions={mentions} />}
    </>
  );
}

function Messages({
  account,
  group,
  people,
  glance,
}: {
  account: string;
  group: boolean;
  people: People;
  glance: Glance;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const senderOf = ({ fromMe, id }: Message): Sender =>
    !fromMe
      ? 'other'
      : id !== null && people.journal.isAgent(id)
        ? 'agent'
        : 'own';
  const byId = originals(glance);
  const authorOf = (jid: string | null) =>
    jid === null
      ? { name: 'Mensagem', tone: null }
      : people.isSelf(jid)
        ? { name: 'Você', tone: null }
        : { name: people.name(jid), tone: hue(jid) };
  return itemsOf(glance, senderOf, new Date()).map(
    ({ key, joined, message }) => {
      if (!message) return null;
      const { participant, quote, forwarded, deletion, timestamp } = message;
      const author = group && !message.fromMe && !joined ? participant : null;
      return (
        <li
          key={key}
          className={[senderOf(message), joined && 'joined']
            .filter(Boolean)
            .join(' ')}
        >
          {author && (
            <bdi className={`author tone-${hue(author)}`}>
              {people.name(author)}
            </bdi>
          )}
          {forwarded && !deletion && <Line icon="share" words="Encaminhada" />}
          {quote && !deletion && (
            <QuoteBox
              quote={quote}
              original={(quote.id && byId.get(quote.id)) || null}
              author={authorOf(quote.participant)}
            />
          )}
          <Said account={account} message={message} />
          <time>{clock(timestamp)}</time>
        </li>
      );
    },
  );
}

type Place = { key: string; top: number; middle: number };

/**
 * The last messages of a chat, beside its row and out of the list. It is there to be read: only a
 * click on it does something, which is to open the chat, as one on the row.
 */
function Box({
  item,
  part: {
    account: { account },
    model: { people },
  },
  glance,
  onOpen,
}: {
  item: ChatItem;
  part: Part;
  glance: Glance;
  onOpen: (item: ChatItem) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Where its row was as it came. It stays there, also when the row goes elsewhere. */
  const place = useRef<Place | null>(null);
  const atEnd = useRef(true);
  const { key } = item;
  useLayoutEffect(() => {
    const element = box.current!;
    const settle = () => {
      const { style } = element;
      const { marginTop, marginBottom } = getComputedStyle(element);
      const [least, foot] = [parseFloat(marginTop), parseFloat(marginBottom)];
      const before = place.current;
      if (before?.key !== key) {
        const row = document.querySelector(
          `#chats [data-key="${CSS.escape(key)}"].row`,
        );
        // After a long way with the keys, it is drawn a moment later.
        if (!row) return;
        const { top, height } = row.getBoundingClientRect();
        place.current = { key, top, middle: top + height / 2 };
        atEnd.current = true;
        if (before) element.dataset.way = top < before.top ? 'up' : 'down';
        const { right } = row.closest('.list')!.getBoundingClientRect();
        style.left = `${right}px`;
        style.maxWidth = `${innerWidth - right - 2 * least}px`;
      }
      const { top: wanted, middle } = place.current!;
      const most = innerHeight - foot - element.offsetHeight;
      const top = Math.max(least, Math.min(wanted, most));
      style.top = `${top - least}px`;
      style.transformOrigin = `0 ${middle - top}px`;
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    };
    settle();
    // Names and photos can change its height.
    const sizes = new ResizeObserver(settle);
    sizes.observe(element);
    sizes.observe(element.firstElementChild!);
    return () => sizes.disconnect();
  });
  useLayoutEffect(() => {
    const element = box.current!;
    return () => leave(element, 'peeked');
  }, []);
  return (
    <div
      ref={box}
      className="peeked"
      data-peeked
      onScroll={({ currentTarget }) => {
        const { scrollTop, clientHeight, scrollHeight } = currentTarget;
        atEnd.current = scrollTop + clientHeight >= scrollHeight - 1;
      }}
      onClick={() => onOpen(item)}
    >
      <PeopleContext value={people}>
        <ol key={key}>
          <Messages
            account={account}
            group={item.chat.jid.endsWith('@g.us')}
            people={people}
            glance={glance}
          />
        </ol>
      </PeopleContext>
    </div>
  );
}

/** `peeked` is the chat that is looked at, if there is one. */
export function Peeked({
  peeked,
  onOpen,
}: {
  peeked: { item: ChatItem; part: Part; glance: Glance; by: By } | null;
  onOpen: (item: ChatItem) => void;
}) {
  return createPortal(
    // Read aloud only when it was asked for: the mouse goes over many rows.
    <div role="status" aria-hidden={peeked?.by === 'mouse'}>
      {peeked && (
        <Tint color={peeked.part.color}>
          <Box {...peeked} onOpen={onOpen} />
        </Tint>
      )}
    </div>,
    document.body,
  );
}
