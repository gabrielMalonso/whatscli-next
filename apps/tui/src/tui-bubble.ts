import type { Model } from './tui-model.js';
import { clock, color, hue, icon } from './tui-parts.js';
import type { Rect } from './tui-parts.js';
import { Canvas, clip, safeText, spansWidth, wrapSpans } from './tui-screen.js';
import type { Span, Style } from './tui-screen.js';
import type { Message, Outgoing } from './tui-types.js';

/** Text quoted from another message. */
export const quotedText = 0xc3c6c6;

const mediaKinds: Record<string, [string, string]> = {
  imageMessage: [icon.image, 'Foto'],
  videoMessage: [icon.video, 'Vídeo'],
  ptvMessage: [icon.video, 'Recado de vídeo'],
  audioMessage: [icon.audio, 'Áudio'],
  documentMessage: [icon.file, 'Documento'],
  stickerMessage: [icon.image, 'Figurinha'],
  lottieStickerMessage: [icon.image, 'Figurinha'],
  contactMessage: [icon.contact, 'Contato'],
  contactsArrayMessage: [icon.contact, 'Contatos'],
  locationMessage: [icon.place, 'Localização'],
  liveLocationMessage: [icon.place, 'Localização em tempo real'],
  pollCreationMessage: [icon.poll, 'Enquete'],
  pollCreationMessageV3: [icon.poll, 'Enquete'],
};

function size(bytes: number | null): string {
  if (bytes === null) return '';
  return bytes < 1e6
    ? `${Math.max(1, Math.round(bytes / 1000))} kB`
    : `${(bytes / 1e6).toFixed(1).replace('.', ',')} MB`;
}

/** The attachment line of a message: icon and what it is. */
export function attachment(
  type: string | null,
  message?: Pick<Message, 'media' | 'contacts'>,
): string | null {
  const kind = type ? mediaKinds[type] : undefined;
  if (!kind) return null;
  const card = message?.contacts?.cards[0];
  const name = message?.media?.fileName ?? card?.displayName ?? card?.name;
  return `${kind[0]} ${name ? safeText(name).replace(/\n/g, ' ') : kind[1]}`;
}

const hiddenTypes = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'senderKeyDistributionMessage',
  'pollUpdateMessage',
]);

/** Content the runtime could not read yet, a system event, or a normal message. */
export function kindOf(
  message: Message,
): 'hidden' | 'system' | 'waiting' | 'normal' {
  if (message.deletion.source) return 'normal';
  // 2 is CIPHERTEXT, the only system stub that stands for a person's message.
  if (message.stubType === 2) return 'waiting';
  if (message.stubType) return 'system';
  if (message.contentType === null) return 'waiting';
  return hiddenTypes.has(message.contentType) ? 'hidden' : 'normal';
}

/** *bold*, _italic_, ~strike~ and links, as WhatsApp shows them. */
export function rich(
  text: string,
  linkStyle: Style = { fg: color.read },
): Span[] {
  const spans: Span[] = [];
  const pattern =
    /(https?:\/\/\S+)|(?<![\p{L}\p{N}])([*_~])(?=\S)([^\n]*?\S)\2(?![\p{L}\p{N}])/gu;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) spans.push({ text: text.slice(at, match.index) });
    const [whole, link, mark, inner] = match;
    spans.push(
      link
        ? { text: link, style: linkStyle }
        : {
            text: inner!,
            style:
              mark === '*'
                ? { bold: true }
                : mark === '_'
                  ? { italic: true }
                  : { strike: true },
          },
    );
    at = match.index + whole.length;
  }
  if (at < text.length) spans.push({ text: text.slice(at) });
  return spans;
}

export function tick(status: number | null): Span | null {
  if (status === 0) return { text: icon.alert, style: { fg: color.danger } };
  if (status === 1) return { text: icon.clock };
  if (status === 2) return { text: icon.sent };
  if (status === 3) return { text: icon.delivered };
  if (status !== null && status > 3)
    return { text: icon.delivered, style: { fg: color.read } };
  return null;
}

export type Bubble = {
  side: 'in' | 'out';
  bg: number;
  rows: Span[][];
  /** Rows drawn over a quote box. */
  quote: { from: number; to: number; fg: number } | null;
  width: number;
  /** The tag on its last row; empty without one. */
  reactions: Span[];
  /** The stored message, which a menu can act on. */
  message?: Message;
};

export function bubble(
  message: Pick<
    Message,
    | 'text'
    | 'contentType'
    | 'media'
    | 'contacts'
    | 'quote'
    | 'reactions'
    | 'fromMe'
  > & { forwarded?: true },
  options: {
    limit: number;
    bg: number;
    author: Span | null;
    meta: Span[];
    note: string | null;
    /** A reaction from here on its way. */
    reacting?: 'adding' | 'removing' | null;
    quoteAuthor: string;
    quoteColor: number;
  },
): Bubble {
  const { limit, meta, author, note } = options;
  const rows: Span[][] = [];
  const soft: Style = { fg: color.muted };
  if (author) rows.push([{ ...author, text: clip(author.text, limit) }]);
  if (message.forwarded)
    rows.push([
      {
        text: clip(`${icon.forward} Encaminhada`, limit),
        style: { ...soft, italic: true },
      },
    ]);
  let quote: Bubble['quote'] = null;
  if (message.quote) {
    const body =
      message.quote.state === 'deleted'
        ? 'Mensagem apagada'
        : (message.quote.text ??
          attachment(message.quote.contentType) ??
          'Mensagem indisponível');
    const from = rows.length;
    rows.push([
      { text: '  ' },
      {
        text: clip(options.quoteAuthor, limit - 4),
        style: { fg: options.quoteColor, bold: true },
      },
      { text: '  ' },
    ]);
    const lines = wrapSpans(rich(safeText(body), {}), limit - 4);
    for (const [index, line] of lines.slice(0, 2).entries())
      rows.push([
        { text: '  ' },
        ...line.map(({ text, style }) => ({
          text,
          style: { fg: quotedText, ...style },
        })),
        {
          text: index === 1 && lines.length > 2 ? '…' : '',
          style: { fg: quotedText },
        },
        { text: '  ' },
      ]);
    quote = { from, to: rows.length, fg: options.quoteColor };
  }
  if (note)
    rows.push(
      ...wrapSpans([{ text: note, style: { ...soft, italic: true } }], limit),
    );
  else {
    const file = attachment(message.contentType, message);
    if (file) {
      const detail = message.media ? size(message.media.bytes) : '';
      rows.push([
        {
          text: clip(file, limit - detail.length - 2),
          style: { fg: 0xd7dada },
        },
        ...(detail ? [{ text: `  ${detail}`, style: soft }] : []),
      ]);
    }
    if (message.text)
      rows.push(...wrapSpans(rich(safeText(message.text)), limit));
    else if (!file)
      rows.push([
        { text: 'Abra no celular para ver', style: { ...soft, italic: true } },
      ]);
  }
  const metaWidth = spansWidth(meta);
  const last = rows.at(-1)!;
  const content = Math.max(...rows.map(spansWidth));
  const inline = spansWidth(last) + 2 + metaWidth;
  let width = Math.max(content, metaWidth);
  if (inline <= limit) {
    width = Math.max(width, inline);
    last.push(
      { text: ' '.repeat(width - spansWidth(last) - metaWidth) },
      ...meta,
    );
  } else rows.push([{ text: ' '.repeat(width - metaWidth) }, ...meta]);
  const counts = new Map<string, number>();
  for (const { emoji } of message.reactions)
    if (emoji) counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  const reactions = [
    ...[...counts].map(([emoji, count]): Span => ({
      text: `${safeText(emoji)}${count > 1 ? ` ${count}` : ''}`,
    })),
    // In words, so that it cannot be taken for a reaction WhatsApp accepted.
    ...(options.reacting
      ? [
          {
            text: `${icon.clock} ${options.reacting === 'adding' ? 'reagindo…' : 'removendo…'}`,
            style: { fg: color.muted, italic: true },
          },
        ]
      : []),
  ];
  return {
    side: message.fromMe ? 'out' : 'in',
    bg: options.bg,
    rows,
    quote,
    width,
    reactions: reactions.flatMap((span, index) =>
      index ? [{ text: ' ' }, span] : [span],
    ),
  };
}

export function metaSpans(
  at: number | null,
  by: 'here' | 'agent' | 'device',
  mark: Span | null,
  edited = false,
): Span[] {
  const style: Style = { fg: by === 'agent' ? color.agentText : 0xb0b8b4 };
  return [
    ...(by === 'agent' ? [{ text: `${icon.agent} agente  `, style }] : []),
    ...(edited ? [{ text: 'Editada  ', style }] : []),
    { text: at ? clock(new Date(at * 1000)) : '--:--', style },
    ...(mark ? [{ text: ` ${mark.text}`, style: mark.style ?? style }] : []),
  ];
}

/** Who wrote a message, as a quote of it says. */
export function quoteAuthor(
  model: Model,
  message: Message,
): { name: string; fg: number } {
  const jid = message.participant || (model.current?.jid ?? '');
  return message.fromMe
    ? { name: 'Você', fg: color.green }
    : { name: model.personName(jid), fg: hue(jid)[1] };
}

export function outgoing(model: Model, item: Outgoing, limit: number): Bubble {
  const uncertain = item.state === 'uncertain';
  const { quote } = item;
  const author = quote && quoteAuthor(model, quote);
  return bubble(
    {
      text: item.text,
      contentType: 'conversation',
      fromMe: true,
      media: null,
      contacts: null,
      quote: quote && {
        reference: {
          jid: quote.jid,
          id: quote.id,
          participant: quote.participant,
        },
        source: 'embedded',
        state: 'available',
        text: quote.text,
        contentType: quote.contentType,
      },
      reactions: [],
    },
    {
      limit,
      bg: color.own,
      author: null,
      note: null,
      quoteAuthor: author?.name ?? '',
      quoteColor: author?.fg ?? 0,
      meta: uncertain
        ? [
            {
              text: `${icon.alert} Não confirmada. Confira no celular antes de reenviar`,
              style: { fg: color.warning },
            },
          ]
        : metaSpans(
            item.at,
            'here',
            item.state === 'sending' ? tick(1) : tick(2),
          ),
    },
  );
}

/** Returns the columns the bubble takes. */
export function drawBubble(
  canvas: Canvas,
  area: Rect,
  y: number,
  item: Bubble,
): { x: number; w: number } {
  const width = item.width + 4;
  const x = item.side === 'in' ? area.x + 2 : area.x + area.w - 2 - width;
  // One third of a row above and below the text.
  canvas.rect(x * 2, y * 3 + 2, width * 2, item.rows.length * 3 + 2, item.bg);
  if (item.quote) {
    const { from, to, fg } = item.quote;
    const shade = ((item.bg >> 1) & 0x7f7f7f) + 0x060606;
    canvas.fill(x + 2, y + 1 + from, item.width, to - from, shade);
    for (let row = from; row < to; row++)
      canvas.text(x + 2, y + 1 + row, '▌', { fg });
  }
  for (const [index, row] of item.rows.entries()) {
    const quoted =
      item.quote && index >= item.quote.from && index < item.quote.to;
    canvas.spans(
      x + 2 + (quoted ? 2 : 0),
      y + 1 + index,
      quoted ? row.slice(1) : row,
      { fg: color.text },
    );
  }
  if (item.reactions.length) {
    const tag = [{ text: '  ' }, ...item.reactions, { text: '  ' }];
    canvas.spans(
      // Wider than a short bubble, it still ends inside the pane.
      Math.min(x + 2, area.x + area.w - 2 - spansWidth(tag)),
      y + item.rows.length + 1,
      tag,
      { fg: color.text, bg: 0x333636 },
    );
  }
  return { x, w: width };
}

/** One line of what a message says, for the list. */
export function summary(message: Message): Span[] {
  if (message.deletion.source)
    return [
      { text: `${icon.blocked} Mensagem apagada`, style: { italic: true } },
    ];
  const file = attachment(message.contentType, message);
  const text = safeText(message.text ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
  if (!file && !text)
    return [
      {
        text:
          kindOf(message) === 'waiting'
            ? 'Aguardando esta mensagem'
            : 'Mensagem',
        style: { italic: true },
      },
    ];
  return [
    ...(file ? [{ text: text ? `${file.split(' ')[0]} ` : file }] : []),
    ...rich(text, {}),
  ];
}
