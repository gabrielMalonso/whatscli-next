import { connect } from 'node:net';
import { until } from './until.ts';

/** Requests of the X11 protocol, the only ones needed here. */
const getWindowAttributes = 3;
const queryTree = 15;
const internAtom = 16;
const getProperty = 20;
const sendEvent = 25;
const setInputFocus = 42;
const getInputFocus = 43;
const grabServer = 36;
const getImage = 73;
const queryExtension = 98;

/** Where these are among the attributes of a window. */
const mapState = 26;
const overridesRedirect = 27;
const viewable = 2;

const clientMessage = 33;
const windowName = 39;
/** Where the keys are on the keyboard of a virtual screen. */
const keycodes = { Enter: 36, Escape: 9 } as const;

type Screen = {
  /** A request, padded to four bytes, with its own length in it. */
  ask: (code: number, detail: number, body?: Buffer) => void;
  /** The answer to the oldest request that has one. */
  answer: () => Promise<Buffer>;
  /** The window behind all the others. */
  root: number;
  /** Every window directly on the screen. */
  windows: () => Promise<number[]>;
};

const numbers = (...values: number[]): Buffer => {
  const body = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => body.writeUInt32LE(value, index * 4));
  return body;
};

const named = (name: string): Buffer => {
  const body = Buffer.alloc(4 + name.length);
  body.writeUInt16LE(name.length, 0);
  body.write(name, 4, 'latin1');
  return body;
};

/**
 * Talks to a screen, and returns when it handled all that was asked. Nobody else changes it
 * meanwhile, unless `alone` is false.
 */
async function on<T>(
  display: string,
  talk: (screen: Screen) => Promise<T>,
  alone = true,
): Promise<T> {
  const socket = connect(`/tmp/.X11-unix/X${display}`);
  try {
    let bytes = Buffer.alloc(0);
    let wake = () => {};
    let failure: Error | null = null;
    socket.on('data', (data) => {
      bytes = Buffer.concat([bytes, data]);
      wake();
    });
    socket.on('error', (error) => {
      failure = error;
      wake();
    });
    const read = async (size: number): Promise<Buffer> => {
      while (bytes.length < size) {
        if (failure) throw failure;
        await new Promise<void>((resolve) => (wake = resolve));
      }
      const part = bytes.subarray(0, size);
      bytes = bytes.subarray(size);
      return part;
    };
    const ask: Screen['ask'] = (code, detail, body = Buffer.alloc(0)) => {
      const padded = Buffer.alloc(4 + Math.ceil(body.length / 4) * 4);
      padded.writeUInt8(code, 0);
      padded.writeUInt8(detail, 1);
      padded.writeUInt16LE(padded.length / 4, 2);
      body.copy(padded, 4);
      socket.write(padded);
    };
    const answer = async (): Promise<Buffer> => {
      let head = await read(32);
      // Events, such as another keyboard being used, come in between.
      while (head[0]! > 1) head = await read(32);
      if (head[0] !== 1)
        throw new Error(
          `The screen refused request ${head[10]} with error ${head[1]}`,
        );
      return Buffer.concat([head, await read(head.readUInt32LE(4) * 4)]);
    };

    // Little-endian, version 11.0, without a key: the screen is of this user.
    socket.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const head = await read(8);
    if (head[0] !== 1) throw new Error('The screen refused the connection');
    const setup = await read(head.readUInt16LE(6) * 4);
    const vendor = Math.ceil(setup.readUInt16LE(16) / 4) * 4;
    const root = setup.readUInt32LE(32 + vendor + setup[21]! * 8);

    const windows = async (): Promise<number[]> => {
      ask(queryTree, 0, numbers(root));
      const tree = await answer();
      return Array.from({ length: tree.readUInt16LE(16) }, (_, index) =>
        tree.readUInt32LE(32 + index * 4),
      );
    };
    // Until this connection ends: no window goes in between.
    if (alone) ask(grabServer, 0);
    const result = await talk({ ask, answer, root, windows });
    ask(getInputFocus, 0);
    await answer();
    return result;
  } finally {
    socket.destroy();
  }
}

/**
 * Asks the windows of a screen to close, as the close button of a window manager does. The
 * virtual screen has none, and WebDriver closes the page without asking the app.
 */
export async function askToClose(display: string): Promise<void> {
  await on(display, async ({ ask, answer, windows }) => {
    const atom = async (name: string): Promise<number> => {
      ask(internAtom, 0, named(name));
      return (await answer()).readUInt32LE(8);
    };
    const protocols = await atom('WM_PROTOCOLS');
    const close = await atom('WM_DELETE_WINDOW');
    for (const window of await windows()) {
      ask(getWindowAttributes, 0, numbers(window));
      // As a window manager, which leaves these alone: menus, and the words under the mouse. GTK
      // would destroy that one, and often the app ends a moment later.
      if ((await answer())[overridesRedirect]) continue;
      const body = Buffer.alloc(40);
      body.writeUInt32LE(window, 0);
      body.writeUInt8(clientMessage, 8);
      body.writeUInt8(32, 9);
      body.writeUInt32LE(window, 12);
      body.writeUInt32LE(protocols, 16);
      body.writeUInt32LE(close, 20);
      ask(sendEvent, 0, body);
    }
  });
}

/** Whether something floats over the windows of a screen, such as the words under the mouse. */
export const floats = (display: string): Promise<boolean> =>
  on(display, async ({ ask, answer, windows }) => {
    for (const window of await windows()) {
      ask(getWindowAttributes, 0, numbers(window));
      const attributes = await answer();
      if (attributes[mapState] === viewable && attributes[overridesRedirect])
        return true;
    }
    return false;
  });

/** The window with this title, when it is on screen. */
const shown = (display: string, title: string): Promise<number | null> =>
  on(display, async ({ ask, answer, windows }) => {
    for (const window of await windows()) {
      ask(getProperty, 0, numbers(window, windowName, 0, 0, 64));
      const name = await answer();
      const length = name.readUInt32LE(16);
      if (name.toString('latin1', 32, 32 + length) !== title) continue;
      ask(getWindowAttributes, 0, numbers(window));
      if ((await answer())[mapState] === viewable) return window;
    }
    return null;
  });

/**
 * Waits for a dialog of the system, presses a key in it, and waits for it to go. WebDriver only
 * reaches the page.
 */
export async function answerDialog(
  display: string,
  title: string,
  key: keyof typeof keycodes,
): Promise<void> {
  const window = await until(`the dialog "${title}"`, () =>
    shown(display, title),
  );
  await on(display, async ({ ask, answer }) => {
    ask(queryExtension, 0, named('XTEST'));
    const test = (await answer())[9]!;
    // Without a window manager nobody gives it the keyboard.
    ask(setInputFocus, 0, numbers(window, 0));
    const fakeInput = 2;
    const [press, release] = [2, 3];
    for (const event of [press, release]) {
      const body = Buffer.alloc(32);
      body.writeUInt8(event, 0);
      body.writeUInt8(keycodes[key], 1);
      ask(test, fakeInput, body);
    }
  });
  await until(
    `the dialog "${title}" to go`,
    async () => (await shown(display, title)) === null,
  );
}

/** What a part of a screen showed at a moment, as `Date.now()` says it: four bytes for a pixel, blue first. */
export type Seen = { at: number; pixels: Buffer };

/** Looks at a part of a screen as often as it can, and tells each look, until one is enough. */
export async function film(
  display: string,
  { x, y, width, height }: Record<'x' | 'y' | 'width' | 'height', number>,
  isEnough: (seen: Seen) => boolean,
): Promise<void> {
  const body = numbers(0, 0, 0, 0xffffffff);
  [x, y, width, height].forEach((value, at) =>
    body.writeUInt16LE(value, 4 + at * 2),
  );
  await on(
    display,
    async ({ ask, answer, root }) => {
      body.writeUInt32LE(root, 0);
      const wholePixels = 2;
      for (;;) {
        const before = Date.now();
        ask(getImage, wholePixels, body);
        const pixels = (await answer()).subarray(32);
        if (isEnough({ at: (before + Date.now()) / 2, pixels })) return;
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
    },
    false,
  );
}
