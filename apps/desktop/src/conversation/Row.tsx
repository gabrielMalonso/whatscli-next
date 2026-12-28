import { memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import { parseInline, parseText } from './format.ts';
import type { Inline } from './format.ts';
import { Icon } from './icons.tsx';
import {
  clock,
  kindOf,
  mediaKind,
  oneLine,
  safeText,
  size,
} from './message.ts';
import type { Item, Message, Sender } from './message.ts';

/** Quotes show two lines, so there is no reason to read more. */
const quotedLength = 300;
const personTones = 7;

/** One of the authors' colors, always the same for a person. */
export function toneOf(jid: string): number {
  let hash = 0;
  for (const character of jid) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % personTones;
}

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
 * What a message carries besides text, as a line of words. The media step replaces the
 * inside of this component with the photo, the player or a button that opens the file.
 */
function Attachment({ message }: { message: Message }) {
  const kind = mediaKind(message.contentType);
  if (!kind) return null;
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
        {[name && label, bytes].filter(Boolean).join(' · ')}
      </span>
    </div>
  );
}

function Tick({ status }: { status: number | null }) {
  if (status === null) return null;
  if (status <= 0)
    return (
      <span className="failed">
        <Icon name="failed" label="Falha no envio" />
      </span>
    );
  if (status === 1) return <Icon name="waiting" label="Enviando" />;
  if (status === 2) return <Icon name="sent" label="Enviada" />;
  if (status === 3) return <Icon name="delivered" label="Entregue" />;
  return (
    <span className="read">
      <Icon name="delivered" label="Lida" />
    </span>
  );
}

export type Author = { name: string; tone: number | null };

function QuoteBox({ message, author }: { message: Message; author: Author }) {
  const quote = message.quote!;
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
      <span className="note">
        <Icon name="blocked" />{' '}
        {message.deletion === 'chat-delete-boundary'
          ? 'Conteúdo indisponível'
          : 'Mensagem apagada'}
      </span>
    );
  if (kindOf(message) === 'waiting')
    return (
      <span className="note">
        <Icon name="waiting" /> Aguardando esta mensagem
      </span>
    );
  if (!message.text && !mediaKind(message.contentType))
    return <span className="note">Abra no celular para ver</span>;
  return (
    <>
      <Attachment message={message} />
      {message.text && <Text text={message.text} />}
    </>
  );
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
};

/** Drawn again only when its own message, names or sender change. */
export const Row = memo(function Row(props: RowProps) {
  const { message, day, joined, sender, author, quoted, quotedTone, target } =
    props;
  const classes = ['row', sender, joined && 'joined', target && 'target'];
  return (
    <li
      className={classes.filter(Boolean).join(' ')}
      data-key={props.id}
      onAnimationEnd={target ? props.onLanded : undefined}
    >
      {day && <h3 className="day">{day}</h3>}
      {message ? (
        <div className="bubble">
          {author !== null && message.participant && (
            <div className={`author tone-${toneOf(message.participant)}`}>
              <bdi>{author}</bdi>
            </div>
          )}
          {quoted !== null && !message.deletion && (
            <QuoteBox
              message={message}
              author={{ name: quoted, tone: quotedTone }}
            />
          )}
          <Body message={message} />
          <span className="meta">
            {message.edit && <span>editada</span>}
            {sender === 'agent' && <span className="mark">agente</span>}
            <time
              title={
                message.timestamp ? fullTime(message.timestamp) : undefined
              }
            >
              {clock(message.timestamp)}
            </time>
            {message.fromMe && <Tick status={message.status} />}
          </span>
          {message.reactions.length > 0 && (
            <div className="reactions" aria-label="Reações">
              {message.reactions.map(({ emoji, count }) => (
                <span key={emoji}>
                  {emoji}
                  {count > 1 && ` ${count}`}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="notice">Atualização da conversa</p>
      )}
    </li>
  );
});
