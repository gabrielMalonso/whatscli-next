import { chmodSync, mkdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { until } from './until.ts';
import type { Visits } from './visits.ts';

/**
 * The commands that only read: `ReadCommand` in `crates/bridge/src/protocol.rs`, and `download` in
 * `media.rs`. Any other one is an action, also one that does not exist yet.
 */
const reads: ReadonlySet<string> = new Set([
  'status',
  'chats',
  'chat',
  'contact',
  'group',
  'messages',
  'messages-since',
  'message-days',
  'events',
  'search',
  'calls',
  'pinned-messages',
  'starred',
  'stickers',
  'profile-pictures',
  'saved-contact',
  'request',
  'download',
]);

export type Command = Record<string, unknown> & { command: string };

type Runtime = { write: (line: string) => void; output: () => string };

/**
 * One invented account. The app talks to a socket of the test, which writes down each command,
 * passes it on to the fictional server, and can go away or lose an answer.
 */
export class Account {
  /** Every command the app sent, in order. */
  readonly commands: Command[] = [];
  /** Those with which the app read a chat because the person saw it. See `Visits`. */
  readonly seen: Command[] = [];
  readonly name: string;
  readonly number: string;
  /** The account's data directory, as the app knows it. */
  readonly directory: string;
  private readonly runtime: Runtime;
  private readonly index: 1 | 2;
  private readonly target: string;
  private readonly visits: Visits;
  private server: Server | null = null;
  /** Each open connection of the app, and what it asked for. */
  private readonly sockets = new Map<Socket, Command | null>();
  private cut: string | null = null;
  private file: Buffer | null = null;
  private held: {
    which: (command: Command) => boolean;
    after: number;
    until: Promise<void>;
  } | null = null;

  constructor(
    index: 1 | 2,
    settings: { name: string; expectAccount: string; dataDir: string },
    directory: string,
    runtime: Runtime,
    /** Of all the accounts, because one chat is on screen. */
    visits: Visits,
  ) {
    this.visits = visits;
    this.index = index;
    this.name = settings.name;
    this.number = settings.expectAccount;
    this.target = `${settings.dataDir}/control.sock`;
    this.directory = directory;
    this.runtime = runtime;
    mkdirSync(directory, { mode: 0o700 });
  }

  /**
   * The commands that do something in WhatsApp, but for `seen`. A `reupload` asks the phone for a
   * file.
   */
  get actions(): Command[] {
    return this.commands.filter(
      (one) =>
        (!reads.has(one.command) || one.reupload === true) &&
        !this.seen.includes(one),
    );
  }

  /** Straight to the runtime, as another program does. */
  private async ask(command: Command): Promise<string> {
    const socket = connect(this.target);
    socket.write(`${JSON.stringify(command)}\n`);
    let answer = '';
    for await (const data of socket) answer += String(data);
    return answer;
  }

  /** An agent sends a text through the runtime. The app only hears of it. */
  async agentSends(jid: string, text: string): Promise<void> {
    const answer = await this.ask({
      command: 'send',
      expectAccount: this.number.replace('+', ''),
      key: `agente-${text}`,
      jid,
      text,
    });
    if (!answer.includes('"ok":true')) throw new Error(answer);
  }

  /** WhatsApp answered a change of a chat, or another one took its place. The app is not asked. */
  async ended({ key }: Command): Promise<void> {
    await until(
      'the end of the change',
      async () =>
        !(await this.ask({ command: 'request', key })).includes(
          '"status":"queued"',
        ),
    );
  }

  /** The commands whose answer the app is still taking, but the one that waits for a change. */
  get pending(): Command[] {
    return [...this.sockets.values()]
      .filter((command) => command !== null)
      .filter(({ waitMs }) => waitMs === undefined);
  }

  /** The runtime starts to answer, or answers again. */
  async up(): Promise<void> {
    const socket = `${this.directory}/control.sock`;
    const server = createServer((client) => this.pass(client));
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      server.listen(socket, resolve);
    });
    chmodSync(socket, 0o600);
    this.server = server;
  }

  /** Nothing listens any more, as when the runtime stops. */
  async down(): Promise<void> {
    const { server } = this;
    this.server = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of this.sockets.keys()) socket.destroy();
    await closed;
  }

  /** The next answer to this command never reaches the app, though the runtime did it. */
  loseAnswerTo(command: string): void {
    this.cut = command;
  }

  /** Every file that is brought has these bytes from now on, whatever the message says of it. */
  fileIs(bytes: Buffer): void {
    this.file = bytes;
  }

  /**
   * Answers to these commands wait for the function it returns, though the runtime did it. About
   * `after` bytes of each one come before.
   */
  holdAnswersTo(
    which: string | ((command: Command) => boolean),
    after = 0,
  ): () => void {
    let release = () => {};
    const until = new Promise<void>((resolve) => (release = resolve));
    this.held = {
      which:
        typeof which === 'string' ? ({ command }) => command === which : which,
      after,
      until,
    };
    return () => {
      this.held = null;
      release();
    };
  }

  private pass(client: Socket): void {
    this.sockets.set(client, null);
    client.on('close', () => this.sockets.delete(client));
    client.on('error', () => client.destroy());
    let first = Buffer.alloc(0);
    let runtime: Socket | null = null;
    client.on('data', (data) => {
      // After the line comes a file, when the app sends one.
      if (runtime) {
        // No faster than the runtime takes it, which is how much the app says that left.
        if (runtime.write(data)) return;
        client.pause();
        return void runtime.once('drain', () => client.resume());
      }
      first = Buffer.concat([first, data]);
      const end = first.indexOf('\n');
      if (end < 0) return;
      const command = JSON.parse(first.toString('utf8', 0, end)) as Command;
      this.commands.push(command);
      if (this.visits.explain(this.number, command)) this.seen.push(command);
      this.sockets.set(client, command);
      if (this.file && command.command === 'download')
        return void this.give(command, this.file, client);
      const lost = this.cut === command.command;
      if (lost) this.cut = null;
      const answers = connect(this.target);
      runtime = answers;
      answers.on('error', () => client.destroy());
      answers.write(first);
      // The app closes when it no longer wants an answer, such as a photo that left the screen.
      client.on('close', () => answers.destroy());
      if (lost) answers.resume().on('end', () => client.destroy());
      else if (this.held?.which(command)) hold(answers, client, this.held);
      else answers.pipe(client);
    });
  }

  /** The lines of the runtime around the bytes of the test, which go in one block. */
  private async give(
    command: Command,
    bytes: Buffer,
    client: Socket,
  ): Promise<void> {
    const answer = await this.ask(command);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    client.write(answer.slice(0, answer.indexOf('\n') + 1));
    client.write(Buffer.concat([length, bytes, Buffer.alloc(4)]));
    const { id } = command;
    const data = { bytes: bytes.length, sha256: '0'.repeat(64) };
    client.end(`${JSON.stringify({ id, ok: true, data })}\n`);
  }

  /**
   * Someone writes now, in the newest chat with `chat`, one word, in its name or JID.
   */
  async receive(chat: string, text: string): Promise<void> {
    await this.tell(`@${chat} ${text}`, `Received in account ${this.index},`);
  }

  /** Changes how the runtime takes what comes next: `pnpm fictional` lists the orders. */
  async order(order: string): Promise<void> {
    await this.tell(`!${order}`, `Account ${this.index}: ${order}`);
  }

  private async tell(line: string, answer: string): Promise<void> {
    const before = this.runtime.output().length;
    this.runtime.write(`${this.index} ${line}`);
    await until(`the fictional server to take "${line}"`, () =>
      this.runtime.output().slice(before).includes(answer),
    );
  }
}

/** Passes the first bytes of an answer, and the rest when it may go on. */
function hold(
  from: Socket,
  to: Socket,
  { after, until }: { after: number; until: Promise<void> },
): void {
  const goOn = () => void until.then(() => from.pipe(to));
  if (!after) return goOn();
  let passed = 0;
  const some = (data: Buffer) => {
    to.write(data);
    passed += data.length;
    if (passed < after) return;
    from.off('data', some).pause();
    goOn();
  };
  from.on('data', some).on('end', () => to.end());
}
