import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { Account, Command } from './account.ts';
import { until } from './until.ts';

/** It says "conta inventada, de um teste", and links nothing. */
const png = readFileSync(
  join(
    import.meta.dirname,
    '../../crates/fictional-server/src/relinking.png.txt',
  ),
  'utf8',
).trim();

/** What the phone did with the QR, or with the code. */
/** `unreached`: WhatsApp cannot be reached, and nothing is linked. */
type Phone = 'nothing' | 'unreached' | 'read' | 'confirmed';

/**
 * The runtime of an account that the app is adding, which the test plays. Once the phone confirms,
 * it is one of the invented accounts of the fictional server.
 */
export class Newcomer {
  phone: Phone = 'nothing';
  readonly commands: Command[] = [];
  private readonly directory: string;
  private readonly account: Account;
  private server: Server | null = null;

  constructor(home: string, account: Account) {
    this.directory = join(
      home,
      '.local/state/whatscli-next/accounts',
      // The first name that the app gives.
      'app-1',
    );
    this.account = account;
  }

  /** Answers once the app has run `start`, which waits for it. */
  async up(): Promise<void> {
    await until('the app to start it', () =>
      Promise.resolve(existsSync(join(this.directory, 'started'))),
    );
    // Its `start` says the process, which is how the app knows it for its own.
    const { pid } = JSON.parse(
      await this.ask('{"id":"a","command":"status"}\n'),
    );
    writeFileSync(join(this.directory, 'pid'), String(pid));
    const socket = join(this.directory, 'control.sock');
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      let line = '';
      client.on('data', (data) => {
        line += String(data);
        if (!line.endsWith('\n')) return;
        const command = JSON.parse(line) as Command;
        this.commands.push(command);
        void this.answer(line, command).then(
          (answer) => client.end(answer),
          (error: unknown) => {
            // Until this one is down, the scenario fails for it.
            if (this.server === server) throw error;
            client.destroy();
          },
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    chmodSync(socket, 0o600);
    this.server = server;
  }

  get isUp(): boolean {
    return this.server !== null;
  }

  down(): void {
    this.server?.close();
    this.server = null;
  }

  private ask(line: string): Promise<string> {
    const server = connect(join(this.account.directory, 'control.sock'));
    server.write(line);
    return text(server);
  }

  private async answer(line: string, request: Command): Promise<string> {
    const { command, id } = request;
    if (command === 'stop') {
      this.down();
      return `${JSON.stringify({ id, ok: true })}\n`;
    }
    const own = {
      unlink: { unlinked: true },
      'pair-qr': { png },
      'pair-code': { code: 'AB3K9XQ2' },
    }[command];
    if (own) return `${JSON.stringify({ id, ok: true, data: own })}\n`;
    const answer = await this.ask(line);
    if (command !== 'status') return answer;
    const { data, ...rest } = JSON.parse(answer);
    const { phone } = this;
    const pairing = {
      hasLinkedCredentials: phone === 'read' || phone === 'confirmed',
      qrAvailable: phone === 'nothing',
      ...(phone !== 'confirmed' && { accountJid: null }),
    };
    const connection = phone === 'confirmed' ? rest.connection : 'connecting';
    const recovery = phone === 'unreached' && {
      state: 'waiting-retry',
      reason: 'connection-lost-or-timed-out',
      attempt: 2,
    };
    return `${JSON.stringify({ ...rest, connection, ...(recovery && { recovery }), data: { ...data, ...pairing } })}\n`;
  }
}
