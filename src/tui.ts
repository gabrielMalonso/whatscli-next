import type { ReadStream, WriteStream } from 'node:tty';
import { CommandError } from './errors.js';
import { parseInput } from './tui-input.js';
import type { InputEvent } from './tui-input.js';
import { Model } from './tui-model.js';
import type { TuiCall } from './tui-model.js';
import { color, render } from './tui-view.js';
import type { View } from './tui-view.js';

// Alternate screen, no line wrap, mouse clicks and wheel, bracketed paste, and
// the window background in the same color as the panels.
export const enterTerminal = `\x1b[?1049h\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b]11;#${color.panel.toString(16).padStart(6, '0')}\x07\x1b[6 q\x1b[2J`;
export const leaveTerminal =
  '\x1b[0m\x1b[0 q\x1b]111\x07\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?7h\x1b[?25h\x1b[?1049l';

const refreshMs = 1000;
const escapeMs = 40;

/** Runs until the person quits. Closing it never affects the runtime or the agents. */
export async function runTui({
  call,
  label,
  input = process.stdin,
  output = process.stdout,
  now = Date.now,
}: {
  call: TuiCall;
  label: string;
  input?: ReadStream;
  output?: WriteStream;
  now?: () => number;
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
      // Synchronized output: the terminal shows each frame whole.
      output.write(`\x1b[?2026h\x1b[?25l${frame}${cursor}\x1b[?2026l`);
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
  const model = new Model(call, draw, now);
  const handle = (event: InputEvent) => {
    if (event.type !== 'mouse') {
      if (model.input(event, view?.pageRows ?? 10)) finish();
      return;
    }
    const { x, y } = event;
    if (event.action === 'press') {
      const hit = view?.hits.findLast(
        (item) =>
          x >= item.x &&
          x < item.x + item.w &&
          y >= item.y &&
          y < item.y + item.h,
      );
      if (hit) model.act(hit.action);
      return;
    }
    const area = view?.areas.findLast(
      ({ from, to }) => x >= from && x < to,
    )?.area;
    model.wheel(area ?? 'messages', event.action === 'up' ? -1 : 1);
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
    output.write(enterTerminal);
    draw();
    void model.refresh();
    timer = setInterval(() => void model.refresh(), refreshMs);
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
