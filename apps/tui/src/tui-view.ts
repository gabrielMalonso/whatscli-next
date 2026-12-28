import { drawAgents } from './tui-agents.js';
import { drawChatPane } from './tui-chat-pane.js';
import { drawList } from './tui-list.js';
import { drawMenu, menuStands } from './tui-menu.js';
import type { Model } from './tui-model.js';
import { color } from './tui-parts.js';
import type { Rect, View } from './tui-parts.js';
import { Canvas, clip } from './tui-screen.js';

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
