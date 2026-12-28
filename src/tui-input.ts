export type InputEvent =
  | {
      type: 'key';
      /** A named key, or the typed character. */
      name: string;
      ctrl: boolean;
      alt: boolean;
      shift: boolean;
    }
  | { type: 'paste'; text: string }
  /** The terminal window gained or lost the keyboard. */
  | { type: 'focus'; focused: boolean }
  | {
      type: 'mouse';
      /** `menu` is the right button; `up` and `down` are the wheel. */
      action: 'press' | 'menu' | 'move' | 'up' | 'down';
      x: number;
      y: number;
    };
export type MouseEvent = Extract<InputEvent, { type: 'mouse' }>;
export type TypedEvent = Exclude<InputEvent, { type: 'mouse' | 'focus' }>;

const letters: Record<string, string> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  F: 'end',
  H: 'home',
  Z: 'tab',
};
const numbers: Record<string, string> = {
  1: 'home',
  3: 'delete',
  4: 'end',
  5: 'pageup',
  6: 'pagedown',
  7: 'home',
  8: 'end',
};
const codes: Record<string, string> = {
  9: 'tab',
  13: 'enter',
  27: 'escape',
  127: 'backspace',
};

function key(name: string, modifiers = 0): InputEvent {
  return {
    type: 'key',
    name,
    shift: (modifiers & 1) !== 0,
    alt: (modifiers & 2) !== 0,
    ctrl: (modifiers & 4) !== 0,
  };
}

/**
 * Decodes terminal input. `rest` is an unfinished sequence to prepend to the
 * next chunk; with `final`, a lone escape is the Escape key.
 */
export function parseInput(
  data: string,
  final = false,
): { events: InputEvent[]; rest: string } {
  const events: InputEvent[] = [];
  let at = 0;
  while (at < data.length) {
    const rest = data.slice(at);
    if (rest.startsWith('\x1b[200~')) {
      const end = rest.indexOf('\x1b[201~');
      if (end < 0) return { events, rest };
      events.push({ type: 'paste', text: rest.slice(6, end) });
      at += end + 6;
      continue;
    }
    if (rest.startsWith('\x1b[I') || rest.startsWith('\x1b[O')) {
      events.push({ type: 'focus', focused: rest[2] === 'I' });
      at += 3;
      continue;
    }
    // eslint-disable-next-line no-control-regex
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rest);
    if (mouse) {
      const button = Number(mouse[1]);
      const action =
        button === 64
          ? 'up'
          : button === 65
            ? 'down'
            : button === 35
              ? 'move'
              : mouse[4] === 'm'
                ? null
                : button === 0
                  ? 'press'
                  : button === 2
                    ? 'menu'
                    : null;
      if (action)
        events.push({
          type: 'mouse',
          action,
          x: Number(mouse[2]) - 1,
          y: Number(mouse[3]) - 1,
        });
      at += mouse[0].length;
      continue;
    }
    // eslint-disable-next-line no-control-regex
    const sequence = /^\x1b(?:\[([\d;:]*)([A-Za-z~])|O([A-Z]))/.exec(rest);
    if (sequence) {
      const [code = '', modifier] = (sequence[1] ?? '').split(';');
      const letter = sequence[2] ?? sequence[3] ?? '';
      const modifiers =
        letter === 'Z' ? 1 : Math.max(0, Number.parseInt(modifier ?? '1') - 1);
      const name =
        letter === '~'
          ? numbers[code]
          : letter === 'u'
            ? (codes[code] ?? String.fromCodePoint(Number(code) || 0xfffd))
            : letters[letter];
      if (name) events.push(key(name, modifiers));
      at += sequence[0].length;
      continue;
    }
    if (rest[0] === '\x1b') {
      const unfinished =
        rest.length === 1 ||
        // eslint-disable-next-line no-control-regex
        /^\x1b(?:\[[<\d;:]*|O)$/.test(rest);
      if (unfinished && !final) return { events, rest };
      if (rest.length === 1 || unfinished || rest[1] === '\x1b') {
        events.push(key('escape'));
        at += rest[1] === '\x1b' ? 1 : rest.length;
        continue;
      }
      const [next] = parseInput(
        String.fromCodePoint(rest.codePointAt(1)!),
      ).events;
      if (next?.type === 'key') events.push({ ...next, alt: true });
      at += 1 + String.fromCodePoint(rest.codePointAt(1)!).length;
      continue;
    }
    const character = String.fromCodePoint(rest.codePointAt(0)!);
    const code = character.codePointAt(0)!;
    if (code === 13) events.push(key('enter'));
    else if (code === 9) events.push(key('tab'));
    else if (code === 127 || code === 8) events.push(key('backspace'));
    // Ctrl+J, which some terminals send for Shift+Enter.
    else if (code === 10) events.push(key('enter', 1));
    else if (code < 27) events.push(key(String.fromCharCode(code + 96), 4));
    else if (code >= 32) events.push(key(character));
    at += character.length;
  }
  return { events, rest: '' };
}
