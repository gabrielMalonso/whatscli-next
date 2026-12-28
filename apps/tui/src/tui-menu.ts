import { messageKey } from './tui-messages.js';
import type { Model } from './tui-model.js';
import { color, icon } from './tui-parts.js';
import type { View } from './tui-parts.js';
import { textWidth } from './tui-screen.js';
import { isEmojiItem } from './tui-types.js';
import type { Menu } from './tui-types.js';

/** An emoji of a menu, two cells wide, and one empty cell on each side. */
const emojiCells = 4;

export function drawMenu(view: View, menu: Menu): void {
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
export function menuStands(model: Model, { chat, message }: Menu): boolean {
  if (!message) return model.painted.has(chat.jid);
  return (
    model.current?.jid === chat.jid &&
    model.messages.some(
      (item) =>
        messageKey(item) === messageKey(message) && !item.deletion.source,
    )
  );
}
