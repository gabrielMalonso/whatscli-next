import { chmodSync, mkdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { until } from './until.ts';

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
  'events',
  'search',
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
  readonly name: string;
  readonly number: string;
  /** The account's data directory, as the app knows it. */
  readonly directory: string;
  private readonly runtime: Runtime;
  private readonly index: 1 | 2;
  private readonly target: string;
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private cut: string | null = null;
  private held: { command: string; until: Promise<void> } | null = null;

  constructor(
    index: 1 | 2,
    settings: { name: string; expectAccount: string; dataDir: string },
    directory: string,
    runtime: Runtime,
  ) {
    this.index = index;
    this.name = settings.name;
    this.number = settings.expectAccount;
    this.target = `${settings.dataDir}/control.sock`;
    this.directory = directory;
    this.runtime = runtime;
    mkdirSync(directory, { mode: 0o700 });
  }

  /** The commands that do something in WhatsApp. A `reupload` asks the phone for a file. */
  get actions(): Command[] {
    return this.commands.filter(
      ({ command, reupload }) => !reads.has(command) || reupload === true,
    );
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
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  /** The next answer to this command never reaches the app, though the runtime did it. */
  loseAnswerTo(command: string): void {
    this.cut = command;
  }

  /** Answers to this command wait for the function it returns, though the runtime did it. */
  holdAnswersTo(command: string): () => void {
    let release = () => {};
    const until = new Promise<void>((resolve) => (release = resolve));
    this.held = { command, until };
    return () => {
      this.held = null;
      release();
    };
  }

  private pass(client: Socket): void {
    this.sockets.add(client);
    client.on('close', () => this.sockets.delete(client));
    client.on('error', () => client.destroy());
    let first = Buffer.alloc(0);
    let runtime: Socket | null = null;
    client.on('data', (data) => {
      // After the line comes a file, when the app sends one.
      if (runtime) return void runtime.write(data);
      first = Buffer.concat([first, data]);
      const end = first.indexOf('\n');
      if (end < 0) return;
      const command = JSON.parse(first.toString('utf8', 0, end)) as Command;
      this.commands.push(command);
      const lost = this.cut === command.command;
      if (lost) this.cut = null;
      const answers = connect(this.target);
      runtime = answers;
      answers.on('error', () => client.destroy());
      answers.write(first);
      // The app closes when it no longer wants an answer, such as a photo that left the screen.
      client.on('close', () => answers.destroy());
      if (lost) answers.resume().on('end', () => client.destroy());
      else if (this.held?.command === command.command)
        void this.held.until.then(() => answers.pipe(client));
      else answers.pipe(client);
    });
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
