import { memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import type { MenuPlace } from '../actions/Menu.tsx';
import { Icon } from '../list/icons.tsx';
import { hue, oneLine, safeText } from '../list/text.ts';
import { inPlace } from '../media/look.ts';
import { Media } from '../media/Media.tsx';
import { parseInline, parseText } from './format.ts';
import type { Inline } from './format.ts';
import { clock, kindOf, mediaKind, size } from './message.ts';
import type { Item, Message, Sender } from './message.ts';

/** Quotes show two lines, so there is no reason to read more. */
const quotedLength = 300;
const inline = (nodes: readonly Inline[]): ReactNode[] =>
  nodes.map((node, index) => {
    if (typeof node === 'string') return node;
    switch (node.type) {
      case 'bold':
        return <strong key={index}>{inline(node.children)}</strong>;
      case 'italic':
        return <em key={index}>{inline(node.children)}</em>;
      case 'strike':
        return <s key={index}>{inline(node.children)}</s>;
      case 'code':
        return <code key={index}>{node.text}</code>;
      case 'link':
        // Text, not a link: nothing here leaves the window.
        return (
          <span key={index} className="link">
            {node.text}
          </span>
        );
    }
  });

const Text = memo(({ text }: { text: string }) =>
  parseText(safeText(text)).map((block, index) => {
    switch (block.type) {
      case 'code':
        return <pre key={index}>{block.text}</pre>;
      case 'quote':
        return (
          <blockquote key={index} dir="auto">
            {inline(block.children)}
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={at} dir="auto">
            {inline(item)}
          </li>
        ));
        return block.start === null ? (
          <ul key={index}>{items}</ul>
        ) : (
          <ol key={index} start={block.start}>
            {items}
          </ol>
        );
      }
      case 'text':
        return (
          <span key={index} className="text">
            {inline(block.children)}
          </span>
        );
    }
  }),
);

/**
 * What a message carries besides text: the photo, sticker or audio itself, or a line of
 * words.
 */
function Attachment({ message }: { message: Message }) {
  const kind = mediaKind(message.contentType);
  if (!kind) return null;
  if (inPlace(message)) return <Media message={message} />;
  const [icon, label] = kind;
  const name = oneLine(message.media?.fileName ?? message.cards.join(', '));
  const bytes = size(message.media?.bytes ?? null);
  return (
    <div className={message.text ? 'attachment' : 'attachment alone'}>
      <Icon name={icon} />
      <span className="file" dir="auto">
        {name || label}
      </span>
      <span className="size">
        {message.media?.viewOnce
          ? 'Abra no celular para ver'
          : [name && label, bytes].filter(Boolean).join(' · ')}
      </span>
    </div>
  );
}

function Tick({ status }: { status: number | null }) {
  if (status === null) return null;
  if (status <= 0) return <Icon name="alert" label="Não enviada" tone="bad" />;
  if (status === 1) return <Icon name="clock" label="Enviando" />;
  if (status === 2) return <Icon name="sent" label="Enviada" />;
  if (status === 3) return <Icon name="delivered" label="Entregue" />;
  return <Icon name="delivered" label="Lida" tone="read" />;
}

export type Author = { name: string; tone: number | null };

export function QuoteBox({
  quote,
  author,
}: {
  quote: NonNullable<Message['quote']>;
  author: Author;
}) {
  const text = quote.deleted
    ? 'Mensagem apagada'
    : (quote.text ??
      mediaKind(quote.contentType)?.[1] ??
      'Mensagem indisponível');
  const short = useMemo(
    () => parseInline(safeText(text.slice(0, quotedLength))),
    [text],
  );
  return (
    <div
      className={`quote ${author.tone === null ? '' : `tone-${author.tone}`}`}
    >
      <div className="author">
        <bdi>{author.name}</bdi>
      </div>
      <div className="quoted" dir="auto">
        {inline(short)}
      </div>
    </div>
  );
}

function Body({ message }: { message: Message }) {
  if (message.deletion)
    return (
      <span className="aside">
        <Icon name="blocked" />{' '}
        {message.deletion === 'chat-delete-boundary'
          ? 'Conteúdo indisponível'
          : 'Mensagem apagada'}
      </span>
    );
  if (kindOf(message) === 'waiting')
    return (
      <span className="aside">
        <Icon name="clock" /> Aguardando esta mensagem
      </span>
    );
  if (!message.text && !mediaKind(message.contentType))
    return <span className="aside">Abra no celular para ver</span>;
  return (
    <>
      <Attachment message={message} />
      {message.text && <Text text={message.text} />}
    </>
  );
}

/** The bubble around a photo, sticker or audio. */
function bubbleOf(message: Message): string {
  const kind = inPlace(message);
  if (!kind) return 'bubble';
  return `bubble ${kind}-in ${kind === 'photo' && !message.text ? 'photo-only' : ''}`;
}

const fullTime = (timestamp: number): string =>
  new Date(timestamp * 1000).toLocaleString('pt-BR');

type RowProps = {
  /** Names the row for the scroller. */
  id: string;
  message: Item['message'];
  day: Item['day'];
  joined: Item['joined'];
  sender: Sender;
  /** Shown above the first message of each person in a group. */
  author: string | null;
  quoted: string | null;
  quotedTone: number | null;
  target: boolean;
  onLanded: () => void;
  /** Sent from here, and nobody knows whether it arrived. */
  unconfirmed: boolean;
  /** The emoji on its way, or one being removed, until the runtime reports it. */
  reacting: string | null;
  /** Opens the menu of the message there. */
  onMenu: (message: Message, at: MenuPlace) => void;
};

/** Drawn again only when its own message, names or sender change. */
export const Row = memo(function Row(props: RowProps) {
  const { message, day, joined, sender, author, quoted, quotedTone, target } =
    props;
  const reacted =
    message !== null && (message.reactions.length > 0 || props.reacting);
  const classes = [
    'entry',
    sender,
    joined && 'joined',
    target && 'target',
    reacted && 'reacted',
  ];
  return (
    <li
      className={classes.filter(Boolean).join(' ')}
      data-key={props.id}
      onAnimationEnd={target ? props.onLanded : undefined}
    >
      {day && <h3 className="day">{day}</h3>}
      {message ? (
        <div
          className={bubbleOf(message)}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onMenu(message, { x: event.clientX, y: event.clientY });
          }}
        >
          {author !== null && message.participant && (
            <div className={`author tone-${hue(message.participant)}`}>
              <bdi>{author}</bdi>
            </div>
          )}
          {quoted !== null && !message.deletion && (
            <QuoteBox
              quote={message.quote!}
              author={{ name: quoted, tone: quotedTone }}
            />
          )}
          <Body message={message} />
          <span className="meta">
            {message.edit && <span>editada</span>}
            {sender === 'agent' && <span className="by">agente</span>}
            <time
              title={
                message.timestamp ? fullTime(message.timestamp) : undefined
              }
            >
              {clock(message.timestamp)}
            </time>
            {message.fromMe && <Tick status={message.status} />}
            {props.unconfirmed && (
              <span className="unconfirmed">
                <Icon name="alert" /> Não confirmada. Confira no celular.
              </span>
            )}
          </span>
          <button
            type="button"
            className="more"
            tabIndex={-1}
            aria-label="Abrir menu da mensagem"
            aria-haspopup="menu"
            onClick={(event) => {
              const { left, bottom } =
                event.currentTarget.getBoundingClientRect();
              props.onMenu(message, { x: left, y: bottom });
            }}
          >
            <Icon name="menu" />
          </button>
          {(message.reactions.length > 0 || props.reacting) && (
            <div className="reactions" aria-label="Reações">
              {message.reactions.map(({ emoji, count }) => (
                <span key={emoji}>
                  {emoji}
                  {count > 1 && ` ${count}`}
                </span>
              ))}
              {props.reacting && (
                <span className="reacting" role="status">
                  {props.reacting}
                  <Icon name="clock" label="Reação a caminho" />
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="event">Atualização da conversa</p>
      )}
    </li>
  );
});
