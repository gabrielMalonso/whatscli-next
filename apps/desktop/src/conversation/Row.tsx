import { memo, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Change } from '../actions/doing.ts';
import { below, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { onlyEmoji } from '../emoji/emojis.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Tick } from '../list/Signs.tsx';
import { Icon } from '../list/icons.tsx';
import { hue, oneLine, safeText } from '../list/text.ts';
import { inPlace } from '../media/look.ts';
import { Media } from '../media/Media.tsx';
import { Thumbnail } from '../media/scene.tsx';
import type { Chosen } from '../select/choosing.ts';
import { Choice } from '../select/Select.tsx';
import { goOn } from '../sending/landing.ts';
import { ShipmentBody } from '../sending/Shipment.tsx';
import type { Look } from '../stickers/favoring.ts';
import { Heart } from '../stickers/Heart.tsx';
import { CallLine } from './CallLine.tsx';
import { MessageCard } from './Card.tsx';
import { Contacts } from './Contacts.tsx';
import { parseInline } from './format.ts';
import { tellsMore } from './menu.ts';
import {
  clock,
  disappearingNotice,
  goneText,
  kindOf,
  mediaKind,
  onceNotice,
  size,
} from './message.ts';
import type { Item, Message, Quote, Sender } from './message.ts';
import { tickOf } from './people.ts';
import { pressed } from './pressed.ts';
import { quotedOf } from './quoted.ts';
import { Reactions } from './Reactions.tsx';
import { Text, inline, useNames } from './Text.tsx';

/** Quotes show two lines, so there is no reason to read more. */
const quotedLength = 300;

/** A file sent from here, which the runtime does not list yet. */
const onItsWay = ({ id, media }: Message): boolean =>
  id === null && media !== null;

/**
 * What a message carries besides text: the photo, sticker, audio, video or document itself,
 * or a line of words.
 */
function Attachment({ message }: { message: Message }) {
  const kind = mediaKind(message.contentType);
  if (!kind) return null;
  if (onItsWay(message)) return <ShipmentBody message={message} />;
  if (inPlace(message)) return <Media message={message} />;
  const [icon, label] = kind;
  const name = oneLine(message.media?.fileName ?? '');
  const bytes = size(message.media?.bytes ?? null);
  return (
    <div className={message.text ? 'attachment' : 'attachment alone'}>
      <Icon name={icon} />
      <span className="file" dir="auto">
        <span className="selectable">{name || label}</span>
      </span>
      <span className="size">
        {[name && label, bytes].filter(Boolean).join(' · ')}
      </span>
    </div>
  );
}

/** The ticks of an own message, which open what is known of it. */
function Ticks({
  message,
  readReceipts,
  onInfo,
}: {
  message: Message;
  readReceipts: boolean | null;
  onInfo: (message: Message) => void;
}) {
  const status = tickOf(message.status, message.jid, readReceipts);
  const tick = <Tick status={status} />;
  if (status === null || !tellsMore(message)) return tick;
  return (
    <button
      type="button"
      className="ticks"
      title="Dados da mensagem"
      {...opens('dialog')}
      onClick={() => onInfo(message)}
    >
      {tick}
    </button>
  );
}

export type Author = { name: string; tone: number | null };

export function QuoteBox({
  quote,
  original,
  author,
  onOpen,
}: {
  quote: NonNullable<Message['quote']>;
  /** The quoted message, when it is loaded. */
  original: Message | null;
  author: Author;
  /** Goes to the quoted message. */
  onOpen?: () => void;
}) {
  const { icon, text, line, thumbnail } = quotedOf(quote, original);
  const short = useMemo(
    // Without half a mention at the cut, which would show as a number.
    () =>
      text === null
        ? [line]
        : parseInline(
            safeText(
              text.length > quotedLength
                ? text.slice(0, quotedLength).replace(/@\d*$/, '')
                : text,
            ),
          ),
    [text, line],
  );
  const named = useNames(quote.mentions);
  return (
    <div
      className={`quote ${author.tone === null ? '' : `tone-${author.tone}`}`}
      {...(onOpen && {
        // Also for the conversation, which then gives the keyboard to the text box.
        ...pressed(onOpen),
        'aria-description': 'Ir para a mensagem',
      })}
    >
      {thumbnail && <Thumbnail base64={thumbnail} />}
      <div className="author">
        <bdi className="selectable">{author.name}</bdi>
      </div>
      <div className="quoted" dir="auto">
        {icon && (
          <>
            <Icon name={icon} />{' '}
          </>
        )}
        <span className="selectable">{inline(short, named, false)}</span>
      </div>
    </div>
  );
}

/** One to be seen once, with what it is when that came. */
function Once({ message }: { message: Message }) {
  const kind = mediaKind(message.contentType);
  if (!kind) return <span className="aside selectable">{onceNotice}</span>;
  return (
    <div className="attachment alone">
      <Icon name={kind[0]} label={kind[1]} />
      <span className="file">
        <span className="selectable">{onceNotice}</span>
      </span>
    </div>
  );
}

/** Whether contacts are all that it shows, which have the hour among them. */
const onlyContacts = (message: Message): boolean =>
  message.contacts.length > 0 &&
  !message.card &&
  !message.text &&
  !message.deletion &&
  !message.viewOnce &&
  kindOf(message) !== 'waiting';

function Body({ message, meta }: { message: Message; meta: ReactNode }) {
  if (message.deletion)
    return (
      <span className="aside selectable">
        <Icon name="blocked" /> {goneText(message.deletion)}
      </span>
    );
  if (message.viewOnce) return <Once message={message} />;
  if (kindOf(message) === 'waiting')
    return (
      <span className="aside selectable">
        <Icon name="clock" /> Aguardando esta mensagem
      </span>
    );
  if (!message.text && !message.card && !mediaKind(message.contentType))
    return <span className="aside selectable">Abra no celular para ver</span>;
  return (
    <>
      {message.card ? (
        <MessageCard card={message.card} mentions={message.mentions} />
      ) : message.contacts.length > 0 ? (
        <Contacts contacts={message.contacts} meta={meta} />
      ) : (
        <Attachment message={message} />
      )}
      {message.text && <Text text={message.text} mentions={message.mentions} />}
    </>
  );
}

/** One to three emoji are drawn large, and without a bubble when they are all that there is. */
function largeOf(message: Message): string {
  const { text, card, contentType, deletion, quote, forwarded } = message;
  if (!text || card || deletion || mediaKind(contentType)) return '';
  const count = onlyEmoji(safeText(text));
  if (!count || kindOf(message) === 'waiting') return '';
  return `large-${count} ${quote || forwarded ? '' : 'emoji-in'}`;
}

/** The bubble around a photo, sticker or audio, or none around some emoji. */
function bubbleOf(message: Message): string {
  // One on its way is as the runtime will list it, so nothing changes its size then.
  const kind = inPlace(onItsWay(message) ? { ...message, id: '' } : message);
  if (!kind) return `bubble ${largeOf(message)}`.trimEnd();
  const alone = kind === 'photo' && !message.text;
  return `bubble ${kind}-in ${alone ? 'photo-only' : ''}`;
}

const fullTime = (timestamp: number): string =>
  new Date(timestamp * 1000).toLocaleString('pt-BR');

type RowProps = {
  /** Names the row for the scroller. */
  id: string;
  message: Item['message'];
  call: Item['call'];
  /** Who started it, in a group. */
  caller: string | null;
  /** What a notice says. */
  notice: string;
  day: Item['day'];
  joined: Item['joined'];
  sender: Sender;
  /** Shown above the first message of each person in a group. */
  author: string | null;
  /** The account that sees the picture of the author, and the name for its initials. */
  account: string;
  named: string | null;
  quoted: string | null;
  quotedTone: number | null;
  /** The message it quotes, when it is loaded. */
  original: Message | null;
  /** At the top of the chat, for everyone in it. */
  pinned: boolean;
  /** Opens the card of who wrote it, there. */
  onAuthor: (jid: string, at: MenuPlace) => void;
  target: boolean;
  onLanded: () => void;
  /** Goes to what a message quotes. */
  onQuote: (quote: Quote) => void;
  /** Of the account, as in `AccountView`. */
  readReceipts: boolean | null;
  /** Sent from here, and nobody knows whether it arrived. */
  unconfirmed: boolean;
  /** The emoji on its way, or one being removed, until the runtime reports it. */
  reacting: string | null;
  /** What was asked for it, which shows only when the runtime reports it. */
  changing: Change | null;
  /** Of its sticker, or null when it can be no favorite. */
  heart: Look | null;
  onHeart: (message: Message) => void;
  /** Opens the menu of the message there. */
  onMenu: (message: Message, at: MenuPlace) => void;
  /** Opens what is known of an own message. */
  onInfo: (message: Message) => void;
  /** Takes the account's reaction off, or null where that cannot be done. */
  unreactOf: (message: Message) => (() => void) | null;
  /** Whether it is chosen, or null while nothing is being chosen. */
  chosen: boolean | null;
  onChoose: (chosen: Chosen) => void;
};

/** The mark of a message that WhatsApp takes away, with how long it lasts under the mouse. */
function Disappearing({ seconds }: { seconds: number | null }) {
  const notice = disappearingNotice(seconds);
  return (
    <span className="by" title={notice}>
      <Icon name="timer" label={notice} />
    </span>
  );
}

const byAgent = 'Enviada por um agente';

/** The hour, with what is known of the message. */
function Meta({ message, row }: { message: Message; row: RowProps }) {
  return (
    <span className="meta">
      {message.edited && <span>Editada</span>}
      {row.sender === 'agent' && (
        <span className="by" title={byAgent}>
          <Icon name="agent" label={byAgent} />
        </span>
      )}
      {row.pinned && <Icon name="pin" label="Fixada" />}
      {message.starred && <Icon name="star" label="Favorita" />}
      {message.disappearing && <Disappearing {...message.disappearing} />}
      <time title={message.timestamp ? fullTime(message.timestamp) : undefined}>
        {clock(message.timestamp)}
      </time>
      {message.fromMe && (
        <Ticks
          message={message}
          readReceipts={row.readReceipts}
          onInfo={row.onInfo}
        />
      )}
      {row.changing && (
        <span role="status">
          <Icon name="clock" /> {row.changing}
        </span>
      )}
      {row.unconfirmed && (
        <span className="unconfirmed">
          <Icon name="alert" /> Não confirmada. Confira no celular.
        </span>
      )}
    </span>
  );
}

/** Drawn again only when its own message, names or sender change. */
export const Row = memo(function Row(props: RowProps) {
  const { message, day, joined, sender, author, quoted, quotedTone, target } =
    props;
  const reacted =
    message !== null && (message.reactions.length > 0 || props.reacting);
  // One that was there as the row was drawn is not new: rows come and go with the scroll.
  const [had] = useState(reacted);
  const choosing = props.chosen !== null && message !== null;
  const meta = message && <Meta message={message} row={props} />;
  const within = message !== null && onlyContacts(message);
  const classes = [
    'entry',
    sender,
    joined && 'joined',
    target && 'target',
    reacted && 'reacted',
    choosing && 'choosing',
  ];
  return (
    <li
      ref={goOn}
      className={classes.filter(Boolean).join(' ')}
      data-key={props.id}
      onAnimationEnd={
        target
          ? ({ animationName }) => {
              if (animationName === 'conversation-found') props.onLanded();
            }
          : undefined
      }
    >
      {choosing && (
        <Choice
          message={message}
          chosen={props.chosen === true}
          onChoose={props.onChoose}
        />
      )}
      {day && <h3 className="day">{day}</h3>}
      {author !== null && message?.participant && (
        // Its name does the same, and is there for Tab.
        <button
          type="button"
          className="portrait"
          tabIndex={-1}
          aria-label={`Foto de ${author}`}
          {...opens('dialog')}
          onClick={({ currentTarget }) =>
            props.onAuthor(message.participant!, below(currentTarget))
          }
        >
          <Avatar
            account={props.account}
            jid={message.participant}
            name={props.named}
          />
        </button>
      )}
      {message ? (
        <div
          className={bubbleOf(message)}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onMenu(message, { x: event.clientX, y: event.clientY });
          }}
        >
          {author !== null && message.participant && (
            <div
              className={`author tone-${hue(message.participant)}`}
              {...pressed((event) => {
                // Who came with the keyboard goes back to the name.
                if (!event.detail) event.stopPropagation();
                props.onAuthor(
                  message.participant!,
                  below(event.currentTarget),
                );
              })}
              {...opens('dialog')}
            >
              <bdi className="selectable">{author}</bdi>
            </div>
          )}
          {message.forwarded && !message.deletion && (
            <div className="aside forwarded">
              <Icon name="share" /> Encaminhada
            </div>
          )}
          {quoted !== null && !message.deletion && (
            <QuoteBox
              quote={message.quote!}
              original={props.original}
              author={{ name: quoted, tone: quotedTone }}
              onOpen={() => props.onQuote(message.quote!)}
            />
          )}
          <Body message={message} meta={within && meta} />
          {!within && meta}
          <button
            type="button"
            className="more only-icon"
            tabIndex={-1}
            aria-label="Abrir menu da mensagem"
            {...opens('menu')}
            onClick={(event) =>
              props.onMenu(message, below(event.currentTarget))
            }
          >
            <Icon name="menu" />
          </button>
          {props.heart && (
            <Heart look={props.heart} onPress={() => props.onHeart(message)} />
          )}
          {reacted && (
            <Reactions
              message={message}
              fresh={!had}
              reacting={props.reacting}
              unreactOf={props.unreactOf}
            />
          )}
        </div>
      ) : props.call ? (
        <CallLine call={props.call} caller={props.caller} />
      ) : (
        <p className="event" dir="auto">
          {safeText(props.notice)}
        </p>
      )}
    </li>
  );
});
