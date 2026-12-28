import { connect } from 'node:net';

/** Requests of the X11 protocol, the only ones needed here. */
const internAtom = 16;
const queryTree = 15;
const sendEvent = 25;
const getInputFocus = 43;
const clientMessage = 33;

/**
 * Asks every window of a screen to close, as the close button of a window manager does. The
 * virtual screen has none, and WebDriver closes the page without asking the app.
 */
export async function askToClose(display: string): Promise<void> {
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
    /** A request, padded to four bytes, with its own length in it. */
    const ask = (code: number, detail: number, body: Buffer): void => {
      const padded = Buffer.alloc(4 + Math.ceil(body.length / 4) * 4);
      padded.writeUInt8(code, 0);
      padded.writeUInt8(detail, 1);
      padded.writeUInt16LE(padded.length / 4, 2);
      body.copy(padded, 4);
      socket.write(padded);
    };
    const answer = async (): Promise<Buffer> => {
      const head = await read(32);
      if (head[0] !== 1) throw new Error('The screen refused a request');
      return Buffer.concat([head, await read(head.readUInt32LE(4) * 4)]);
    };
    const atom = async (name: string): Promise<number> => {
      const body = Buffer.alloc(4 + name.length);
      body.writeUInt16LE(name.length, 0);
      body.write(name, 4, 'latin1');
      ask(internAtom, 0, body);
      return (await answer()).readUInt32LE(8);
    };

    // Little-endian, version 11.0, without a key: the screen is of this user.
    socket.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const head = await read(8);
    if (head[0] !== 1) throw new Error('The screen refused the connection');
    const setup = await read(head.readUInt16LE(6) * 4);
    const vendor = Math.ceil(setup.readUInt16LE(16) / 4) * 4;
    const root = setup.readUInt32LE(32 + vendor + setup[21]! * 8);

    const protocols = await atom('WM_PROTOCOLS');
    const close = await atom('WM_DELETE_WINDOW');
    const tree = Buffer.alloc(4);
    tree.writeUInt32LE(root);
    ask(queryTree, 0, tree);
    const windows = await answer();
    for (let index = 0; index < windows.readUInt16LE(16); index++) {
      const window = windows.readUInt32LE(32 + index * 4);
      const body = Buffer.alloc(40);
      body.writeUInt32LE(window, 0);
      body.writeUInt8(clientMessage, 8);
      body.writeUInt8(32, 9);
      body.writeUInt32LE(window, 12);
      body.writeUInt32LE(protocols, 16);
      body.writeUInt32LE(close, 20);
      ask(sendEvent, 0, body);
    }
    // Its answer comes after the screen handled all of them.
    ask(getInputFocus, 0, Buffer.alloc(0));
    await answer();
  } finally {
    socket.destroy();
  }
}
