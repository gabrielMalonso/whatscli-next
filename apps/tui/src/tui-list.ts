import { attachment, summary, tick } from './tui-bubble.js';
import { formatPhone } from './tui-chats.js';
import { filters } from './tui-model.js';
import type { Model } from './tui-model.js';
import {
  avatar,
  color,
  icon,
  listTime,
  noticeLines,
  titleStyle,
} from './tui-parts.js';
import type { Rect, View } from './tui-parts.js';
import {
  Canvas,
  clip,
  clipSpans,
  graphemes,
  safeText,
  textWidth,
  wrapSpans,
} from './tui-screen.js';
import type { Span } from './tui-screen.js';
import { searchMinimum } from './tui-search.js';
import type {
  ChatRow,
  Filter,
  FoundMessage,
  LatestReaction,
} from './tui-types.js';

/** Rows of a chat in the list: three of text and the line below it. */
const chatRows = 4;
/** Rows of a message result: two of text and the line below them. */
const foundRows = 3;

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

export function drawList(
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
