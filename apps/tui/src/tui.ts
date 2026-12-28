import type { ReadStream, WriteStream } from 'node:tty';
import { CommandError } from '../../../src/errors.js';
import { parseInput } from './tui-input.js';
import type { InputEvent, MouseEvent } from './tui-input.js';
import { Model } from './tui-model.js';
import type { TuiCall } from './tui-types.js';
import { Notifier, windowTitle } from './tui-notify.js';
import { color } from './tui-parts.js';
import { render } from './tui-view.js';
import type { View } from './tui-parts.js';

// Keep the title where the terminal can, alternate screen, no line wrap, mouse
// clicks and wheel, bracketed paste, and the window background in the same
// color as the panels.
const enterTerminal = `\x1b[22;2t\x1b[?1049h\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b]11;#${color.panel.toString(16).padStart(6, '0')}\x07\x1b[6 q\x1b[2J`;
/** An empty title makes Ghostty, which keeps none, choose its own again. */
export const leaveTerminal =
  '\x1b[?1004l\x1b]2;\x07\x1b[23;2t\x1b[0m\x1b[0 q\x1b]111\x07\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1000l\x1b[?7h\x1b[?25h\x1b[?1049l';

/** Pointer movement is reported only while a menu is open. Some terminals
 * replace the click mode with this one, so clicks are asked for again. */
const followPointer = '\x1b[?1003h';
const releasePointer = '\x1b[?1003l\x1b[?1000h';

/** The terminal reports when its window gains or loses the keyboard. */
export const reportFocus = '\x1b[?1004h';

const refreshMs = 1000;
const escapeMs = 40;

/** One mouse event over the last drawn screen. */
export function mouse(
  model: Model,
  view: View,
  { x, y, action }: MouseEvent,
): void {
  const hit = view.hits.findLast(
    (item) =>
      x >= item.x && x < item.x + item.w && y >= item.y && y < item.y + item.h,
  );
  if (action === 'press') {
    // A menu takes clicks only once the person can see it.
    if (hit?.action && view.menu === model.menu) model.act(hit.action);
  } else if (action === 'menu') {
    if (model.menu) model.closeMenu();
    else if (hit?.menu) model.openMenu(hit.menu, { x, y });
  } else if (action === 'move') {
    if (hit?.action?.do === 'choose') model.point(hit.action.index);
  } else {
    const area = view.areas.findLast(
      ({ from, to }) => x >= from && x < to,
    )?.area;
    model.wheel(area ?? 'messages', action === 'up' ? -1 : 1);
  }
}

/** Runs until the person quits. Closing it never affects the runtime or the agents. */
export async function runTui({
  call,
  label,
  input = process.stdin,
  output = process.stdout,
  now = Date.now,
  notifications = true,
}: {
  call: TuiCall;
  label: string;
  input?: ReadStream;
  output?: WriteStream;
  now?: () => number;
  notifications?: boolean;
}): Promise<void> {
  if (!input.isTTY || !output.isTTY)
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Abra em um terminal interativo.',
    );
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const finished = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  let closed = false;
  let queued = false;
  let previous: string[] = [];
  let following = false;
  let title = '';
  /** Unknown, as in a terminal that never reports it, counts as not focused. */
  let focused = false;
  let view: View | undefined;
  const paint = () => {
    queued = false;
    if (closed || output.destroyed) return;
    try {
      view = render(model, output.columns, output.rows, label, new Date(now()));
      const rows = view.canvas.rows();
      let frame = '';
      for (const [index, row] of rows.entries())
        if (row !== previous[index]) frame += `\x1b[${index + 1};1H${row}`;
      previous = rows;
      const cursor = view.cursor
        ? `\x1b[${view.cursor.y + 1};${view.cursor.x + 1}H\x1b[?25h`
        : '';
      const follow = model.menu !== null;
      const pointer =
        follow === following ? '' : follow ? followPointer : releasePointer;
      following = follow;
      const named = windowTitle(label, model.unread);
      const renamed = named === title ? '' : named;
      title = named;
      // Synchronized output: the terminal shows each frame whole.
      output.write(
        `\x1b[?2026h\x1b[?25l${frame}${cursor}${pointer}\x1b[?2026l${renamed}`,
      );
      model.showing(view.shown);
    } catch (error) {
      fail(error);
    }
  };
  const draw = () => {
    if (queued) return;
    queued = true;
    setImmediate(paint);
  };
  // OSC 52, which also reaches the clipboard over SSH. Base64 cannot end the sequence.
  const copy = (text: string) =>
    output.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  const notifier: Notifier | null = notifications
    ? new Notifier(now, (jid): boolean => focused && model.reading(jid))
    : null;
  const model: Model = new Model(
    call,
    draw,
    now,
    copy,
    notifier && ((arrival) => notifier.add(arrival)),
  );
  const handle = (event: InputEvent) => {
    if (event.type === 'focus') {
      focused = event.focused;
      return;
    }
    if (event.type !== 'mouse') {
      if (model.input(event, view?.pageRows ?? 10)) finish();
      return;
    }
    if (view) mouse(model, view, event);
  };
  let pending = '';
  let escape: ReturnType<typeof setTimeout> | undefined;
  const consume = (data: string, final = false) => {
    const { events, rest } = parseInput(pending + data, final);
    pending = rest;
    events.forEach(handle);
  };
  const onData = (data: string | Buffer) => {
    clearTimeout(escape);
    consume(data.toString());
    // A lone escape byte is the Escape key unless the rest of a sequence follows.
    if (pending && !pending.startsWith('\x1b[200~'))
      escape = setTimeout(() => consume('', true), escapeMs);
  };
  const onResize = () => {
    previous = [];
    model.closeMenu();
    draw();
  };
  const onEnd = () => finish();
  const wasRaw = input.isRaw;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onEnd);
    output.on('resize', onResize);
    output.on('error', onEnd);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.on(signal, onEnd);
    input.resume();
    output.write(enterTerminal + (notifier ? reportFocus : ''));
    draw();
    void model.refresh();
    timer = setInterval(() => {
      const news = notifier?.take();
      if (news) output.write(news);
      void model.refresh();
    }, refreshMs);
    await finished;
  } finally {
    closed = true;
    model.stop();
    clearInterval(timer);
    clearTimeout(escape);
    input.off('data', onData);
    input.off('end', onEnd);
    input.off('error', onEnd);
    output.off('resize', onResize);
    if (!output.destroyed)
      await new Promise<void>((resolve) => {
        // A terminal that stopped reading must not keep the program alive.
        setTimeout(resolve, 500).unref();
        output.write(leaveTerminal, () => resolve());
      });
    output.off('error', onEnd);
    input.setRawMode(wasRaw);
    input.pause();
    // Last: closing a window sends several signals, and none may cut this short.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.off(signal, onEnd);
  }
}
