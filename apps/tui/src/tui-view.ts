import {
  Canvas,
  clip,
  clipSpans,
  graphemes,
  safeText,
  spansWidth,
  textWidth,
  wrapSpans,
} from './tui-screen.js';
import type { Span, Style } from './tui-screen.js';
import {
  filters,
  formatPhone,
  isEmojiItem,
  messageKey,
  searchMinimum,
} from './tui-model.js';
import type {
  Action,
  Attempt,
  ChatRow,
  Filter,
  FoundMessage,
  LatestReaction,
  Menu,
  MenuTarget,
  Message,
  Model,
  Outgoing,
} from './tui-model.js';
import type { RequestRecord } from '../../../src/store-types.js';

/** WhatsApp Web's dark colors, plus one for what agents sent. */
export const color = {
  panel: 0x161717,
  wall: 0x0c0e0e,
  raised: 0x242626,
  selected: 0x2e3030,
  menu: 0x323535,
  pointed: 0x454949,
  incoming: 0x242626,
  own: 0x144d37,
  agent: 0x17435c,
  agentText: 0x8fd0f0,
  text: 0xf4f5f5,
  muted: 0x9a9d9d,
  faint: 0x6b6e6e,
  line: 0x303333,
  green: 0x21c063,
  read: 0x53bdeb,
  warning: 0xf5c451,
  danger: 0xf77c8c,
};
/** Rows of a chat in the list: three of text and the line below it. */
const chatRows = 4;
/** Rows of a message result: two of text and the line below them. */
const foundRows = 3;
/** An emoji of a menu, two cells wide, and one empty cell on each side. */
const emojiCells = 4;
/** Text quoted from another message. */
const quotedText = 0xc3c6c6;
/** Quiet background and light text pairs, as WhatsApp gives chats without a photo. */
const people: [number, number][] = [
  [0x123d2b, 0x5fd69a],
  [0x3d2b12, 0xf0b660],
  [0x3f1d2b, 0xf58fb0],
  [0x1b2f4d, 0x8ab8f5],
  [0x33234d, 0xbfa0f7],
  [0x12393d, 0x62cfd9],
  [0x43241a, 0xf79a78],
];
const icon = {
  search: '\u{f0349}',
  sent: '\u{f012c}',
  delivered: '\u{f012d}',
  clock: '\u{f0954}',
  agent: '\u{f06a9}',
  send: '\u{f048a}',
  image: '\u{f02e9}',
  video: '\u{f0567}',
  audio: '\u{f036c}',
  file: '\u{f0219}',
  contact: '\u{f0004}',
  group: '\u{f000e}',
  blocked: '\u{f073a}',
  alert: '\u{f0026}',
  down: '\u{f0045}',
  archive: '\u{f003c}',
  unarchive: '\u{f0f73}',
  opened: '\u{f01ef}',
  unopened: '\u{f01ee}',
  place: '\u{f034e}',
  poll: '\u{f0128}',
  copy: '\u{f018f}',
  reply: '\u{f045a}',
  reaction: '\u{f01f2}',
};

export type Hit = {
  x: number;
  y: number;
  w: number;
  h: number;
  action?: Action;
  /** What a right click here is about. */
  menu?: MenuTarget;
};
export type Area = 'list' | 'messages' | 'agents';
export type View = {
  canvas: Canvas;
  hits: Hit[];
  /** Columns where the wheel scrolls each area. */
  areas: { area: Area; from: number; to: number }[];
  cursor: { x: number; y: number } | null;
  shown: string[];
  pageRows: number;
  /** The menu that was drawn. */
  menu: Menu | null;
};

type Rect = { x: number; y: number; w: number; h: number };

function hue(jid: string): [number, number] {
  let hash = 0;
  for (const character of jid) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return people[Math.abs(hash) % people.length]!;
}

function initials(title: string): string {
  const words = title
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => /^\p{L}/u.test(word));
  return (
    words.length > 1
      ? words[0]![0]! + words.at(-1)![0]!
      : (words[0]?.slice(0, 1) ?? '')
  ).toUpperCase();
}

/** A chat nobody named shows its identifier, which must not look like a name. */
const titleStyle = (title: string, jid: string): Style =>
  title === jid ? { fg: color.muted } : { fg: color.text, bold: true };

/** Phone numbers and unnamed chats get a figure instead of letters. */
function avatar(
  canvas: Canvas,
  x: number,
  y: number,
  jid: string,
  title: string,
): void {
  const [bg, fg] = hue(jid);
  // Five columns by seven thirds of a row look square.
  canvas.rect(x * 2, y * 3 + 1, 10, 7, bg);
  const text =
    (title === jid ? '' : initials(title)) ||
    (jid.endsWith('@g.us') ? icon.group : icon.contact);
  canvas.text(x + (textWidth(text) > 1 ? 1 : 2), y + 1, text, {
    fg,
    bold: true,
  });
}

const two = (value: number) => String(value).padStart(2, '0');
const clock = (date: Date) =>
  `${two(date.getHours())}:${two(date.getMinutes())}`;

function dayDistance(date: Date, now: Date): number {
  const start = (value: Date) =>
    Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return (start(now) - start(date)) / 86400000;
}

function dayLabel(date: Date, now: Date): string {
  const days = dayDistance(date, now);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  if (days > 1 && days < 7) {
    const name = date.toLocaleDateString('pt-BR', { weekday: 'long' });
    return name[0]!.toUpperCase() + name.slice(1);
  }
  return date.toLocaleDateString('pt-BR');
}

function listTime(timestamp: number | null, now: Date): string {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  const label = dayLabel(date, now);
  if (label === 'Hoje') return clock(date);
  return label === 'Ontem' ? label : label.toLowerCase();
}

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
function attachment(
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
function rich(text: string, linkStyle: Style = { fg: color.read }): Span[] {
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

function tick(status: number | null): Span | null {
  if (status === 0) return { text: icon.alert, style: { fg: color.danger } };
  if (status === 1) return { text: icon.clock };
  if (status === 2) return { text: icon.sent };
  if (status === 3) return { text: icon.delivered };
  if (status !== null && status > 3)
    return { text: icon.delivered, style: { fg: color.read } };
  return null;
}

type Bubble = {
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
type Block =
  | { type: 'bubble'; bubble: Bubble; joined: boolean }
  | { type: 'label'; text: string; tone: 'day' | 'system' };

function bubble(
  message: Pick<
    Message,
    | 'text'
    | 'contentType'
    | 'media'
    | 'contacts'
    | 'quote'
    | 'reactions'
    | 'fromMe'
  >,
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

function metaSpans(
  at: number | null,
  by: 'here' | 'agent' | 'device',
  mark: Span | null,
): Span[] {
  const style: Style = { fg: by === 'agent' ? color.agentText : 0xb0b8b4 };
  return [
    ...(by === 'agent' ? [{ text: `${icon.agent} agente  `, style }] : []),
    { text: at ? clock(new Date(at * 1000)) : '--:--', style },
    ...(mark ? [{ text: ` ${mark.text}`, style: mark.style ?? style }] : []),
  ];
}

/** Who wrote a message, as a quote of it says. */
function quoteAuthor(
  model: Model,
  message: Message,
): { name: string; fg: number } {
  const jid = message.participant || (model.current?.jid ?? '');
  return message.fromMe
    ? { name: 'Você', fg: color.green }
    : { name: model.personName(jid), fg: hue(jid)[1] };
}

function blocks(model: Model, limit: number, now: Date): Block[] {
  const result: Block[] = [];
  const group = model.current?.jid.endsWith('@g.us') ?? false;
  let day = '';
  let run = '';
  const separate = (timestamp: number | null) => {
    if (!timestamp) return;
    const label = dayLabel(new Date(timestamp * 1000), now);
    if (label === day) return;
    day = label;
    run = '';
    result.push({ type: 'label', text: label, tone: 'day' });
  };
  for (const message of model.messages) {
    const kind = kindOf(message);
    if (kind === 'hidden') continue;
    separate(message.timestamp);
    if (kind === 'system') {
      const last = result.at(-1);
      if (last?.type !== 'label' || last.tone !== 'system')
        result.push({
          type: 'label',
          text: 'Atualização da conversa',
          tone: 'system',
        });
      run = '';
      continue;
    }
    const by = model.origin(message);
    const person = message.participant ?? '';
    const author = model.personName(person);
    const next = `${message.fromMe} ${message.fromMe ? by : person}`;
    const joined = next === run;
    run = next;
    const quoted = message.quote?.reference.participant;
    const quotedOwn = quoted ? model.isSelf(quoted) : false;
    result.push({
      type: 'bubble',
      joined,
      bubble: Object.assign(
        bubble(message, {
          limit,
          bg: !message.fromMe
            ? color.incoming
            : by === 'agent'
              ? color.agent
              : color.own,
          author:
            group && !message.fromMe && !joined && person
              ? {
                  text: author,
                  style:
                    author === person
                      ? titleStyle(author, person)
                      : { fg: hue(person)[1], bold: true },
                }
              : null,
          meta: metaSpans(
            message.timestamp,
            message.fromMe ? by : 'device',
            message.fromMe ? tick(message.status) : null,
          ),
          note: message.deletion.source
            ? `${icon.blocked} ${message.deletion.source === 'chat-delete-boundary' ? 'Conteúdo indisponível' : 'Mensagem apagada'}`
            : kind === 'waiting'
              ? `${icon.clock} Aguardando esta mensagem`
              : null,
          reacting: model.pendingReaction(message),
          quoteAuthor: quotedOwn
            ? 'Você'
            : quoted
              ? model.personName(quoted)
              : 'Mensagem',
          quoteColor: quoted && !quotedOwn ? hue(quoted)[1] : color.green,
        }),
        { message },
      ),
    });
  }
  for (const item of model.outbox) {
    if (item.jid !== model.current?.jid) continue;
    separate(item.at);
    result.push({
      type: 'bubble',
      joined: run === 'true here',
      bubble: outgoing(model, item, limit),
    });
    run = 'true here';
  }
  return result;
}

function outgoing(model: Model, item: Outgoing, limit: number): Bubble {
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

/** Rows a block takes, and the gap before it. */
function heights(list: readonly Block[]): { top: number; rows: number }[] {
  let y = 0;
  return list.map((block, index) => {
    const before = list[index - 1];
    if (block.type === 'label') {
      const top = y + (index ? 1 : 0);
      y = top + 1;
      return { top, rows: 1 };
    }
    // The last row of a bubble and the first of the next one in its group share
    // a screen row, a third each.
    const shared =
      block.joined &&
      before?.type === 'bubble' &&
      !before.bubble.reactions.length;
    const top = shared ? y - 1 : y;
    const rows = block.bubble.rows.length + 2;
    y = top + rows;
    return { top, rows };
  });
}

/** Returns the columns the bubble takes. */
function drawBubble(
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
function summary(message: Message): Span[] {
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

const firstName = (name: string): string =>
  name.startsWith('+') ? name : name.split(' ')[0]!;

function reactionPreview(
  model: Model,
  chat: ChatRow,
  { row, emoji, target }: LatestReaction,
): Span[] {
  const title = model.title(chat);
  const who = row.fromMe
    ? 'Você '
    : row.participant
      ? `${firstName(model.personName(row.participant))} `
      : title === chat.jid || chat.jid.endsWith('@g.us')
        ? ''
        : `${firstName(title)} `;
  const say = (text: string) =>
    who ? who + text : text[0]!.toUpperCase() + text.slice(1);
  // Without its target it can also be a removed reaction.
  if (!target) return [{ text: say('atualizou uma reação') }];
  return [
    {
      text: say(`reagiu ${emoji ? `com ${safeText(emoji)} ` : ''}a: "`),
    },
    ...summary(target),
    { text: '"' },
  ];
}

function preview(model: Model, chat: ChatRow): Span[] {
  const last = chat.lastMessage;
  if (!last) return [];
  const reaction = model.newestReaction(chat);
  if (reaction) return reactionPreview(model, chat, reaction);
  const message = model.previews.get(chat.jid)?.message;
  const current = message?.id === last.id ? message : undefined;
  const spans: Span[] = [];
  if (last.fromMe) {
    if (current && model.origin(current) === 'agent')
      spans.push({ text: `${icon.agent} `, style: { fg: color.agentText } });
    const mark = current ? tick(current.status) : null;
    if (mark) spans.push({ ...mark, text: `${mark.text} ` });
  } else if (chat.jid.endsWith('@g.us') && current?.participant)
    spans.push({
      text: `${firstName(model.personName(current.participant))}: `,
    });
  if (current) return [...spans, ...summary(current)];
  const file = attachment(last.contentType);
  return file ? [...spans, { text: file }] : spans;
}

/** One line around the matched text, which stays in view and stands out. */
function foundLine({ message, excerpt }: FoundMessage, width: number): Span[] {
  if (!excerpt) return clipSpans(summary(message), width);
  const { match, after } = excerpt;
  let { before } = excerpt;
  if (textWidth(before) + textWidth(match) >= width) {
    // A third of the line, or more when little text follows.
    const free = width - textWidth(match) - 1;
    const room = Math.min(
      free - 1,
      Math.max(Math.floor(width / 3), free - textWidth(after)),
    );
    let tail = '';
    for (const part of graphemes(before).toReversed()) {
      if (textWidth(part + tail) > room) break;
      tail = part + tail;
    }
    before = `…${tail.trimStart()}`;
  }
  return clipSpans(
    [
      { text: before },
      { text: match, style: { fg: color.green, bold: true } },
      { text: after },
    ],
    width,
  );
}

const filterNames: Record<Filter, string> = {
  all: 'Tudo',
  unread: 'Não lidas',
  archived: 'Arquivadas',
};

/** Up to three lines, so a refusal is readable in a narrow window. */
function noticeLines(text: string, width: number): string[] {
  if (!text) return [];
  const lines = wrapSpans([{ text: safeText(text) }], width).map((line) =>
    line.map((span) => span.text).join(''),
  );
  return lines.length > 3
    ? [...lines.slice(0, 2), clip(lines.slice(2).join(' '), width)]
    : lines;
}

function drawList(
  view: View,
  model: Model,
  area: Rect,
  label: string,
  now: Date,
): void {
  const { canvas, hits } = view;
  const { x, w } = area;
  canvas.fill(x, 0, w, area.h, color.panel);
  canvas.text(x + 2, 1, 'WhatsApp', { fg: color.text, bold: true });
  const account = clip(
    [label, model.phone && formatPhone(model.phone)].filter(Boolean).join('  '),
    w - 16,
  );
  const online = model.reachable !== false && model.connection === 'open';
  const right = x + w - 2 - textWidth(account);
  canvas.text(right, 1, account, { fg: color.muted });
  canvas.text(right - 2, 1, '■', {
    fg: online
      ? color.green
      : model.reachable === null
        ? color.faint
        : color.warning,
  });
  canvas.rect((x + 1) * 2, 3 * 3 - 1, (w - 2) * 2, 5, color.raised);
  canvas.text(x + 3, 3, icon.search, {
    fg: model.focus === 'search' ? color.green : color.muted,
  });
  const room = w - 9;
  const query = model.query;
  const shown =
    textWidth(query) > room ? `…${query.slice(-(room - 1))}` : query;
  const end = canvas.text(
    x + 6,
    3,
    query || model.focus === 'search' ? shown : 'Pesquisar',
    { fg: query ? color.text : color.muted },
  );
  if (model.focus === 'search') view.cursor = { x: end, y: 3 };
  hits.push({ x: x + 1, y: 2, w: w - 2, h: 3, action: { do: 'search' } });
  let column = x + 1;
  for (const filter of filters) {
    const active = model.filter === filter;
    const count = filter === 'unread' && model.unread ? ` ${model.unread}` : '';
    const next = canvas.tag(column, 5, filterNames[filter] + count, {
      fg: active ? 0xd9fdd3 : color.muted,
      bg: active ? color.own : color.raised,
    });
    hits.push({
      x: column,
      y: 5,
      w: next - column,
      h: 1,
      action: { do: 'filter', filter },
    });
    column = next + 1;
  }
  const top = 7;
  const notice =
    model.reachable === false
      ? model.problem
      : model.reachable && model.connection !== 'open'
        ? 'Sem conexão com o WhatsApp'
        : null;
  // With one pane on screen, what an action answered shows here.
  const said = model.narrow ? (model.toast ?? model.notice) : null;
  const lines = noticeLines(said ?? notice ?? '', w - 4);
  const bottom = area.h - (lines.length ? lines.length + 1 : 0);
  for (const [index, line] of lines.entries())
    canvas.text(x + 2, area.h - lines.length + index, line, {
      fg: said && said === model.toast ? color.text : color.warning,
    });
  const items = listItems(model);
  const heights = items.map((item) =>
    item.type === 'chat' ? chatRows : item.type === 'found' ? foundRows : 2,
  );
  /** The first item to draw so that this one is the last whole one. */
  const firstBefore = (last: number) => {
    // The line below the last item may be cut.
    let room = bottom - top + 1;
    let first = last + 1;
    while (first > 0 && (room -= heights[first - 1]!) >= 0) first--;
    return Math.min(first, Math.max(0, last));
  };
  // Writing in the open chat, a result of another chat is not what is chosen.
  const picked =
    model.focus === 'composer' && model.pickedElsewhere ? null : model.picked;
  const chats = items.flatMap((item) =>
    item.type === 'chat' ? [item.chat] : [],
  );
  const open = chats[model.position(chats)];
  const selected = items.findIndex((item) =>
    picked
      ? item.type === 'found' && item.found === picked
      : item.type === 'chat' && item.chat === open,
  );
  if (model.focus !== 'composer' && model.follow && selected >= 0)
    model.listScroll = Math.min(
      // The first one of a group shows its heading too.
      items[selected - 1]?.type === 'heading' ? selected - 1 : selected,
      Math.max(model.listScroll, firstBefore(selected)),
    );
  model.listScroll = Math.max(
    0,
    Math.min(model.listScroll, firstBefore(items.length - 1)),
  );
  canvas.clipRows(top, bottom, () => {
    let y = top;
    let index = model.listScroll;
    for (; index < items.length && y < bottom; index++) {
      const item = items[index]!;
      const h = heights[index]!;
      if (item.type === 'heading' || item.type === 'note')
        canvas.text(
          x + 2,
          y + (model.searchText ? 0 : 1),
          clip(item.text, w - 3),
          item.type === 'heading'
            ? { fg: color.green, bold: true }
            : { fg: color.muted },
        );
      else if (item.type === 'chat') {
        const { chat } = item;
        view.shown.push(chat.jid);
        model.painted.set(chat.jid, { chat, at: { x: x + 9, y: y + 1 } });
        drawChat(
          canvas,
          model,
          chat,
          { x, y, w, h: 3 },
          index === selected
            ? color.selected
            : model.menu?.chat.jid === chat.jid && !model.menu.message
              ? color.raised
              : null,
          now,
        );
        hits.push({
          x,
          y,
          w,
          h,
          action: { do: 'open', jid: chat.jid },
          menu: { chat },
        });
      } else {
        const { found } = item;
        if (index === selected) canvas.fill(x + 1, y, w - 2, 2, color.selected);
        drawFound(canvas, model, found, { x, y, w, h: 2 }, now);
        hits.push({ x, y, w, h, action: { do: 'open-found', found } });
      }
      if (h > 2)
        canvas.text(x + 1, y + h - 1, '─'.repeat(w - 2), { fg: color.line });
      y += h;
    }
    // The end is near the screen: read the next results before it is reached.
    if (index > items.length - 10) void model.moreFound();
  });
}

type ListItem =
  | { type: 'chat'; chat: ChatRow }
  | { type: 'found'; found: FoundMessage }
  | { type: 'heading'; text: string }
  | { type: 'note'; text: string };

/** The chats, or while searching the chats and then the messages found. */
function listItems(model: Model): ListItem[] {
  const chats = model.visibleChats.map((chat): ListItem => ({
    type: 'chat',
    chat,
  }));
  const note = (text: string): ListItem => ({ type: 'note', text });
  if (!model.searchText)
    return chats.length
      ? chats
      : [
          note(
            model.reachable === null
              ? 'Carregando conversas…'
              : model.filter === 'unread'
                ? 'Nenhuma conversa não lida.'
                : 'Nenhuma conversa aqui.',
          ),
        ];
  const found = model.foundMessages.map((item): ListItem => ({
    type: 'found',
    found: item,
  }));
  const state = {
    short: `Digite ao menos ${searchMinimum} letras.`,
    waiting: 'Procurando…',
    more: 'Procurando…',
    failed: 'A busca falhou. Role ou digite para repetir.',
    done: found.length ? null : 'Nenhuma mensagem com esse texto.',
  }[model.searching];
  return [
    { type: 'heading', text: 'Conversas' },
    ...(chats.length
      ? chats
      : [note('Nenhuma conversa com esse nome ou número.')]),
    { type: 'heading', text: 'Mensagens' },
    ...found,
    ...(state ? [note(state)] : []),
  ];
}

/** One message result: chat name, date and the matched text. */
function drawFound(
  canvas: Canvas,
  model: Model,
  found: FoundMessage,
  { x, y, w }: Rect,
  now: Date,
): void {
  const chat = model.row(found.jid);
  const title = model.title(chat);
  const left = x + 2;
  const right = x + w - 2;
  const time = listTime(found.message.timestamp, now);
  canvas.text(right - textWidth(time), y, time, { fg: color.muted });
  canvas.text(
    left,
    y,
    clip(title, right - left - textWidth(time) - 1),
    titleStyle(title, chat.jid),
  );
  // Beside the text, so that the name or number stays whole.
  const filed = chat.archived ? `${icon.archive} arquivada` : '';
  const end = right - textWidth(filed);
  canvas.text(end, y + 1, filed, { fg: color.muted });
  canvas.spans(left, y + 1, foundLine(found, end - left - (filed ? 2 : 0)), {
    fg: color.muted,
  });
}

function drawChat(
  canvas: Canvas,
  model: Model,
  chat: ChatRow,
  area: Rect,
  background: number | null,
  now: Date,
): void {
  const { x, y, w } = area;
  if (background !== null) canvas.fill(x + 1, y, w - 2, 3, background);
  const title = model.title(chat);
  avatar(canvas, x + 2, y, chat.jid, title);
  const left = x + 9;
  const right = x + w - 2;
  const unread = chat.unread === true;
  const time = listTime(chat.timestamp, now);
  canvas.text(right - textWidth(time), y, time, {
    fg: unread ? color.green : color.muted,
  });
  canvas.text(
    left,
    y,
    clip(title, right - left - textWidth(time) - 1),
    titleStyle(title, chat.jid),
  );
  let room = right - left;
  if (unread) {
    if (chat.unreadCount && chat.unreadCount > 0) {
      const badge = String(chat.unreadCount);
      const width = badge.length + 2;
      canvas.tag(right - width, y + 1, badge, {
        fg: color.panel,
        bg: color.green,
        bold: true,
      });
      room -= width + 1;
    } else {
      // Unread without a known number is a small square, where WhatsApp has a dot.
      canvas.text(right - 2, y + 1, '■', { fg: color.green });
      room -= 3;
    }
  }
  const lines = wrapSpans(preview(model, chat), room);
  for (const [index, line] of lines.slice(0, 2).entries()) {
    const end = canvas.spans(left, y + 1 + index, line, {
      fg: unread ? 0xc9cccc : color.muted,
    });
    if (index === 1 && lines.length > 2)
      canvas.text(Math.min(end, left + room - 1), y + 2, '…', {
        fg: color.muted,
      });
  }
}

function drawChatPane(
  view: View,
  model: Model,
  area: Rect,
  now: Date,
  back: boolean,
): void {
  const { canvas, hits } = view;
  const { x, w, h } = area;
  canvas.fill(x, 0, w, h, color.wall);
  const chat = model.current;
  if (!chat) {
    const text = 'Escolha uma conversa';
    canvas.text(
      x + Math.floor((w - text.length) / 2),
      Math.floor(h / 2),
      text,
      {
        fg: color.muted,
      },
    );
    return;
  }
  canvas.fill(x, 0, w, 3, color.panel);
  if (!model.painted.has(chat.jid))
    model.painted.set(chat.jid, { chat, at: { x: x + 9, y: 2 } });
  hits.push({ x, y: 0, w, h: 3, menu: { chat } });
  const title = model.title(chat);
  avatar(canvas, x + 2, 0, chat.jid, title);
  const button = `${icon.agent} Agentes`;
  const buttonX = x + w - textWidth(button) - 4;
  const nameEnd = canvas.text(
    x + 9,
    1,
    clip(title, buttonX - x - 11),
    titleStyle(title, chat.jid),
  );
  const other = model.otherChat;
  if (other) {
    const note = 'outra conversa deste número';
    const end = canvas.text(x + 9, 2, note, { fg: color.read });
    // The list shows only this half's state, so say when the other is unread.
    if (other.unread) canvas.text(end + 1, 2, '■', { fg: color.green });
    hits.push({
      x: x + 9,
      y: 2,
      w: textWidth(note),
      h: 1,
      action: { do: 'open', jid: other.jid },
      menu: { chat },
    });
  }
  const phone = chat.contact?.phone && formatPhone(chat.contact.phone);
  const detail =
    chat.contact?.mapping === 'conflict'
      ? 'número em conflito'
      : phone && phone !== title
        ? phone
        : chat.archived
          ? 'arquivada'
          : '';
  canvas.text(nameEnd + 2, 1, clip(detail, buttonX - nameEnd - 3), {
    fg: color.muted,
  });
  canvas.tag(buttonX, 1, button, {
    fg: model.agents ? 0xffffff : color.agentText,
    bg: model.agents ? color.agent : color.raised,
  });
  hits.push({
    x: buttonX,
    y: 0,
    w: x + w - buttonX,
    h: 3,
    action: { do: 'agents' },
  });

  // Text box: grows up to eight lines.
  const boxWidth = w - 4;
  const inner = boxWidth - 8;
  const before = wrapSpans(
    [{ text: model.draft.slice(0, model.cursor) }],
    inner,
  );
  const lines = wrapSpans([{ text: model.draft }], inner).map((line) =>
    line.map((span) => span.text).join(''),
  );
  let cursorRow = before.length - 1;
  let cursorColumn = spansWidth(before.at(-1)!);
  // A word still being typed can wrap only once its next letters count.
  if (textWidth(lines[cursorRow] ?? '') < cursorColumn) {
    cursorRow++;
    cursorColumn = 0;
  }
  if (cursorColumn >= inner) {
    cursorRow++;
    cursorColumn = 0;
  }
  const active = model.focus === 'composer' && model.canWrite;
  const said = model.toast ?? model.notice;
  const hints = said
    ? noticeLines(said, w - 8)
    : [
        clip(
          model.sought
            ? 'Procurando a mensagem na conversa…'
            : active
              ? model.quote
                ? 'Enter envia   Shift+Enter quebra a linha   Esc cancela'
                : 'Enter envia   Shift+Enter quebra a linha   Esc volta à lista'
              : model.focus === 'search' || model.picked
                ? '↑↓ escolhe   Enter abre   Esc limpa'
                : '↑↓ escolhe   Enter escreve   m menu   ^K pesquisa   ^O agentes   q sai',
          w - 8,
        ),
      ];
  for (const [index, line] of hints.entries())
    canvas.text(x + 5, h - hints.length + index, line, {
      fg: !said
        ? color.faint
        : said === model.toast
          ? color.text
          : color.warning,
    });
  const strip = model.quote ? 3 : 0;
  // The header and a few rows of messages stay in view.
  const visible = Math.min(
    8,
    Math.max(1, lines.length, cursorRow + 1),
    h - strip - hints.length - 8,
  );
  const first = Math.max(0, cursorRow - visible + 1);
  const boxTop = h - visible - 2 - hints.length;
  canvas.rect(
    (x + 2) * 2,
    (boxTop - strip) * 3 + 2,
    boxWidth * 2,
    (visible + strip) * 3 + 2,
    color.raised,
  );
  if (!model.draft)
    canvas.text(
      x + 5,
      boxTop + 1,
      model.canWrite ? 'Digite uma mensagem' : 'Só dá para ler esta conversa',
      { fg: color.muted },
    );
  for (let row = 0; row < visible; row++)
    canvas.text(x + 5, boxTop + 1 + row, lines[first + row] ?? '', {
      fg: color.text,
    });
  canvas.text(x + w - 5, boxTop + visible, icon.send, {
    fg: model.draft.trim() ? color.green : color.faint,
  });
  hits.push({
    x: x + 2,
    y: boxTop,
    w: boxWidth,
    h: visible + 2,
    action: { do: 'compose' },
  });
  if (model.quote) {
    const top = boxTop - strip + 1;
    const { name, fg } = quoteAuthor(model, model.quote);
    canvas.fill(x + 4, top, boxWidth - 4, 2, color.wall);
    for (const row of [0, 1]) canvas.text(x + 4, top + row, '▌', { fg });
    canvas.text(x + 6, top, clip(name, boxWidth - 12), { fg, bold: true });
    const [line = [], more] = wrapSpans(summary(model.quote), boxWidth - 9);
    const end = canvas.spans(x + 6, top + 1, line, { fg: quotedText });
    if (more) canvas.text(end, top + 1, '…', { fg: quotedText });
    canvas.text(x + w - 6, top, '✕', { fg: color.muted });
    hits.push({
      x: x + w - 8,
      y: top,
      w: 5,
      h: 2,
      action: { do: 'unquote' },
    });
  }
  hits.push({
    x: x + w - 7,
    y: boxTop,
    w: 5,
    h: visible + 2,
    action: { do: 'send' },
  });
  if (active)
    view.cursor = {
      x: x + 5 + cursorColumn,
      y: boxTop + 1 + cursorRow - first,
    };

  const top = 3;
  const bottom = boxTop - strip;
  view.pageRows = Math.max(1, bottom - top - 3);
  const limit = Math.max(16, Math.min(76, Math.floor(w * 0.68)) - 4);
  const list = blocks(model, limit, now);
  const places = heights(list);
  const total = places.length ? places.at(-1)!.top + places.at(-1)!.rows : 0;
  const maximum = Math.max(0, total + 1 - (bottom - top));
  const keyOf = (block: Block) =>
    block.type === 'bubble' && block.bubble.message
      ? messageKey(block.bubble.message)
      : null;
  const { sought } = model;
  if (sought?.loaded) {
    const place =
      places[list.findIndex((block) => keyOf(block) === sought.key)];
    if (place)
      // In the middle, or from its first row when it is taller than the pane.
      model.scroll = Math.max(
        0,
        total -
          place.top -
          (bottom - top) +
          Math.max(0, (bottom - top - place.rows) >> 1),
      );
    model.landed(place !== undefined);
  }
  if (model.scroll > maximum) model.scroll = maximum;
  if (maximum - model.scroll < 10) void model.olderMessages();
  const offset = bottom - total + model.scroll;
  canvas.clipRows(top, bottom, () => {
    for (const [index, block] of list.entries()) {
      const { top: blockTop, rows } = places[index]!;
      const y = offset + blockTop;
      if (y >= bottom || y + rows <= top) continue;
      if (block.type === 'bubble') {
        // Between the rows it shares with the bubbles around it.
        if (model.marked !== null && keyOf(block) === model.marked)
          canvas.fill(x, y + 1, w, rows - 2, color.pointed);
        const place = drawBubble(canvas, area, y, block.bubble);
        const { message } = block.bubble;
        const from = Math.max(top, y);
        if (message)
          hits.push({
            ...place,
            y: from,
            h: Math.min(bottom, y + rows) - from,
            menu: { chat, message },
          });
      } else {
        const width = textWidth(block.text) + 4;
        const left = x + Math.floor((w - width) / 2);
        if (block.tone === 'day')
          canvas.tag(left, y, ` ${block.text} `, {
            fg: 0xc3c6c6,
            bg: color.raised,
          });
        else canvas.text(left + 2, y, block.text, { fg: color.faint });
      }
    }
    if (!list.length) {
      const text = model.loadingMessages
        ? 'Carregando mensagens…'
        : 'Nenhuma mensagem guardada nesta conversa';
      canvas.text(
        x + Math.floor((w - text.length) / 2),
        Math.floor((top + bottom) / 2),
        text,
        {
          fg: color.faint,
        },
      );
    }
    if (model.scroll > 0) {
      const label = `${icon.down} Mais recentes`;
      const left = x + w - textWidth(label) - 5;
      canvas.tag(left, bottom - 1, label, { fg: color.text, bg: 0x333636 });
      hits.push({
        x: left,
        y: bottom - 1,
        w: textWidth(label) + 2,
        h: 1,
        action: { do: 'bottom' },
      });
    }
  });
  if (back) canvas.text(x, 1, '‹', { fg: color.muted });
}

function describe(
  attempt: Attempt,
  request: RequestRecord | undefined,
): [string, string] {
  const operation = request?.operation;
  switch (attempt.kind) {
    case 'send':
      return [
        icon.send,
        operation?.kind === 'send' ? operation.text : 'Mensagem',
      ];
    case 'send-file':
      return [
        icon.file,
        operation?.kind === 'send-file'
          ? `Arquivo ${operation.path.split('/').at(-1)}${operation.caption ? `: ${operation.caption}` : ''}`
          : 'Arquivo',
      ];
    case 'send-contact':
      return [
        icon.contact,
        operation?.kind === 'send-contact'
          ? `Contato ${operation.name}`
          : 'Contato',
      ];
    case 'react':
      return [
        icon.reaction,
        operation?.kind !== 'react'
          ? 'Reação'
          : 'emoji' in operation
            ? `Reagiu com ${operation.emoji}`
            : 'Removeu a reação',
      ];
    case 'archive': {
      const undo = operation?.kind === 'archive' && !operation.value;
      return [
        undo ? icon.unarchive : icon.archive,
        undo ? 'Desarquivou' : 'Arquivou',
      ];
    }
    case 'mark-read': {
      const undo = operation?.kind === 'mark-read' && !operation.value;
      return [
        undo ? icon.unopened : icon.opened,
        undo ? 'Marcou como não lida' : 'Marcou como lida',
      ];
    }
  }
}

function outcome(request: RequestRecord | undefined): [string, number] {
  if (!request) return ['', color.muted];
  // An accepted archive or read mark needs no second line.
  if (request.appStateResponse?.status === 'version-matched')
    return ['', color.muted];
  if (request.read === 'read') return ['Lida', color.read];
  if (request.delivery === 'delivered') return ['Entregue', color.muted];
  if (request.acceptance === 'server-ack') return ['Enviada', color.muted];
  return request.errorObserved || request.attempt === 'uncertain'
    ? ['Não confirmado', color.warning]
    : ['Sem confirmação ainda', color.muted];
}

function drawAgents(view: View, model: Model, area: Rect, now: Date): void {
  const { canvas, hits } = view;
  const { x, w, h } = area;
  canvas.fill(x, 0, w, h, color.panel);
  // Nothing under the panel takes a click.
  hits.push({ x, y: 0, w, h });
  for (let y = 0; y < h; y++) canvas.text(x, y, '▏', { fg: 0x2c2f2f });
  canvas.text(x + 3, 1, 'O que os agentes fizeram', {
    fg: color.text,
    bold: true,
  });
  canvas.text(x + w - 3, 1, '✕', { fg: color.muted });
  hits.push({ x: x + w - 5, y: 0, w: 5, h: 3, action: { do: 'agents' } });
  const attempts = model.agentAttempts;
  if (!attempts.length)
    canvas.text(x + 3, 4, clip('Nenhuma ação registrada nesta conta.', w - 5), {
      fg: color.muted,
    });
  model.agentScroll = Math.max(
    0,
    Math.min(model.agentScroll, attempts.length - 1),
  );
  let y = 3;
  let day = '';
  canvas.clipRows(3, h, () => {
    for (const attempt of attempts.slice(model.agentScroll)) {
      if (y >= h) break;
      const date = new Date(attempt.at);
      const label = dayLabel(date, now);
      if (label !== day) {
        day = label;
        canvas.text(x + 3, y, label, { fg: color.faint });
        y += 2;
      }
      const request = model.requests.get(attempt.key);
      const [mark, text] = describe(attempt, request);
      const jid = request?.route?.jid ?? attempt.jid;
      const start = y;
      canvas.text(x + 3, y, mark, { fg: color.agentText });
      const time = clock(date);
      canvas.text(x + w - 3 - time.length, y, time, { fg: color.muted });
      canvas.text(x + 6, y, clip(model.personName(attempt.jid), w - 16), {
        fg: color.text,
        bold: true,
      });
      const lines = wrapSpans(rich(safeText(text).replace(/\s+/g, ' ')), w - 9);
      for (const [index, line] of lines.slice(0, 2).entries())
        canvas.spans(
          x + 6,
          ++y,
          index === 1 && lines.length > 2 ? [...line, { text: '…' }] : line,
          { fg: 0xc3c6c6 },
        );
      const [result, tone] = outcome(request);
      if (result) canvas.text(x + 6, ++y, result, { fg: tone });
      hits.push({
        x,
        y: start,
        w,
        h: y - start + 1,
        action: { do: 'open', jid },
      });
      y += 2;
    }
  });
}

function drawMenu(view: View, menu: Menu): void {
  const { canvas, hits } = view;
  // Emoji are cells of one row; the other items have a row each below it.
  const emoji = menu.items.filter(isEmojiItem).length;
  const above = emoji ? emoji - 1 : 0;
  const w = Math.max(
    emoji * emojiCells + 4,
    ...menu.items.map(({ label }) => textWidth(label) + 10),
  );
  const h = menu.items.length - above + 2;
  const { width, height } = canvas;
  // Away from the pointer, on the side that has room.
  const { x: px, y: py } = menu.at;
  const x = px + w <= width ? px : Math.max(0, Math.min(px + 1, width) - w);
  const y = py + h <= height ? py : Math.max(0, Math.min(py + 1, height) - h);
  canvas.fill(x, y, w, h, color.menu);
  hits.push({
    x: 0,
    y: 0,
    w: width,
    h: height,
    action: { do: 'close-menu' },
  });
  // The border takes the click without closing.
  hits.push({ x, y, w, h });
  for (const [index, item] of menu.items.entries()) {
    if (isEmojiItem(item)) {
      const left = x + 2 + index * emojiCells;
      const selected = index === menu.selected;
      canvas.tag(left, y + 1, item.label, {
        fg: color.text,
        bg: item.mine
          ? selected
            ? color.green
            : color.own
          : selected
            ? color.pointed
            : color.menu,
      });
      hits.push({
        x: left,
        y: y + 1,
        w: emojiCells,
        h: 1,
        action: { do: 'choose', index },
      });
      continue;
    }
    const row = y + 1 + index - above;
    if (index === menu.selected)
      canvas.tag(x + 1, row, ' '.repeat(w - 4), {
        fg: color.text,
        bg: color.pointed,
      });
    canvas.text(x + 3, row, icon[item.icon], { fg: color.muted });
    canvas.text(x + 6, row, item.label, { fg: color.text });
    hits.push({ x, y: row, w, h: 1, action: { do: 'choose', index } });
  }
  view.cursor = null;
}

/** A menu closes with the chat or message it is about. */
function menuStands(model: Model, { chat, message }: Menu): boolean {
  if (!message) return model.painted.has(chat.jid);
  return (
    model.current?.jid === chat.jid &&
    model.messages.some(
      (item) =>
        messageKey(item) === messageKey(message) && !item.deletion.source,
    )
  );
}

export function render(
  model: Model,
  width: number,
  height: number,
  label: string,
  now = new Date(),
): View {
  const canvas = new Canvas(
    Math.max(1, width),
    Math.max(1, height),
    color.wall,
  );
  const view: View = {
    canvas,
    hits: [],
    areas: [],
    cursor: null,
    shown: [],
    pageRows: 10,
    menu: null,
  };
  model.painted.clear();
  if (width < 44 || height < 16) {
    model.menu = null;
    canvas.text(
      1,
      0,
      clip('Aumente a janela para ver as conversas.', width - 2),
      {
        fg: color.warning,
      },
    );
    return view;
  }
  const split = width >= 96;
  model.narrow = !split;
  const listWidth = split
    ? Math.max(44, Math.min(54, Math.floor(width * 0.3)))
    : width;
  const drawer = model.agents ? (width >= 150 ? 46 : split ? 42 : width) : 0;
  const pane: Rect = {
    x: split ? listWidth : 0,
    y: 0,
    w: Math.max(
      split ? 50 : 44,
      width - (split ? listWidth : 0) - (split ? drawer : 0),
    ),
    h: height,
  };
  if (split || model.focus !== 'composer') {
    drawList(view, model, { x: 0, y: 0, w: listWidth, h: height }, label, now);
    view.areas.push({ area: 'list', from: 0, to: listWidth });
  }
  if (split || model.focus === 'composer') {
    drawChatPane(view, model, pane, now, !split);
    view.areas.push({ area: 'messages', from: pane.x, to: pane.x + pane.w });
  }
  if (drawer) {
    const area = { x: width - drawer, y: 0, w: drawer, h: height };
    if (view.cursor && view.cursor.x >= area.x) view.cursor = null;
    drawAgents(view, model, area, now);
    view.areas.push({ area: 'agents', from: area.x, to: width });
    if (!split) model.painted.clear();
  }
  if (model.menu && !menuStands(model, model.menu)) model.menu = null;
  if (model.menu) drawMenu(view, model.menu);
  view.menu = model.menu;
  return view;
}
