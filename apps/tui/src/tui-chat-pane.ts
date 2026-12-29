import {
  bubble,
  drawBubble,
  kindOf,
  metaSpans,
  outgoing,
  quoteAuthor,
  quotedText,
  summary,
  tick,
} from './tui-bubble.js';
import type { Bubble } from './tui-bubble.js';
import { formatPhone } from './tui-chats.js';
import { messageKey } from './tui-messages.js';
import type { Model } from './tui-model.js';
import {
  avatar,
  color,
  dayLabel,
  hue,
  icon,
  noticeLines,
  titleStyle,
} from './tui-parts.js';
import type { Rect, View } from './tui-parts.js';
import { clip, spansWidth, textWidth, wrapSpans } from './tui-screen.js';

type Block =
  | { type: 'bubble'; bubble: Bubble; joined: boolean }
  | { type: 'label'; text: string; tone: 'day' | 'system' };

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
            message.edited,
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
    if (!model.has(item.jid)) continue;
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

export function drawChatPane(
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
