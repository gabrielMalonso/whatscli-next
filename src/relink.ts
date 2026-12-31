import {
  DisconnectReason,
  getErrorCodeFromStreamError,
  initAuthCreds,
} from 'baileys';
import type makeWASocket from 'baileys';
import type {
  AuthenticationCreds,
  BinaryNode,
  UserFacingSocketConfig,
  WASocket,
} from 'baileys';
import { CommandError } from './errors.js';
import {
  disconnectCode,
  disconnectReason,
  HANDSHAKE_TIMEOUT_MS,
  reconnectDelay,
  retryDelay,
  transportClosed,
} from './health.js';
import type { RecoveryClock } from './health.js';
import { accountUser } from './identity.js';

/** For WhatsApp to end the connection that paired, as it does before the first login. */
const PAIRED_CLOSE_MS = 10_000;
/** Without a request for the QR or a code for this long, nobody waits for it any more. */
const UNSEEN_MS = 5 * 60_000;

/** What `status` says of linking the account again; null while WhatsApp did not say that it is out. */
export type RelinkView =
  /** It can be asked for. `ended`: why the last try, in this run, came to nothing. */
  | { state: 'available'; ended: string | null }
  /** `offline` from the second time in a row that WhatsApp was not reached. */
  | { state: 'waiting' | 'offline' | 'linking' };

type Source = {
  clock: RecoveryClock;
  /** Whether WhatsApp itself said, to the last connection of this process, that the device is out. */
  isOut: () => boolean;
  /** The number of the account that is out. */
  number: () => string | null;
  /** A connection that only pairs, with credentials that nothing keeps. */
  connect: (creds: AuthenticationCreds) => WASocket;
  /** Puts the confirmed credentials in the place of the old ones, whole or not at all. */
  adopt: (creds: AuthenticationCreds) => void;
  /** Connects the account again, with the credentials that `adopt` left. */
  reopen: () => Promise<void>;
  changed: (view: RelinkView | null) => void;
};

type Run = {
  /** When somebody last wanted the QR or a code. */
  askedAt: number;
  attempts: number;
  linked: boolean;
  socket?: WASocket | undefined;
  closed?: Promise<void> | undefined;
  qr?: string | undefined;
  cancelTimer?: (() => void) | undefined;
};

/** A connection for the phone to link `creds`. It never logs in, so it has no keys to keep. */
export function pairingSocket(
  factory: typeof makeWASocket,
  creds: AuthenticationCreds,
  version: UserFacingSocketConfig['version'],
  logger: NonNullable<UserFacingSocketConfig['logger']>,
): WASocket {
  return factory({
    ...(version ? { version } : {}),
    auth: { creds, keys: { get: () => ({}), set: () => undefined } },
    logger,
    markOnlineOnConnect: false,
    emitOwnEvents: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  });
}

/** Hears from WhatsApp's own stanzas that the device is out: a proxy can answer HTTP 401 too. */
export function watchLoggedOut(
  ws: Pick<WASocket['ws'], 'on'>,
  heard: () => void,
): void {
  ws.on('CB:failure', (node: BinaryNode) => {
    if (Number(node.attrs.reason) === DisconnectReason.loggedOut) heard();
  });
  ws.on('CB:stream:error', (node: BinaryNode) => {
    const { statusCode } = getErrorCodeFromStreamError(node);
    if (statusCode === DisconnectReason.loggedOut) heard();
  });
}

/**
 * Links the account again, once a person asks, when WhatsApp took this device out. It pairs on a
 * connection of its own, which stores nothing: until the phone confirms the same number, the
 * account stays as it was. Another number is refused before it is linked.
 */
export class Relink {
  private run: Run | undefined;
  private ended: string | null = null;
  /** A connection that did not end: another one could be the second. */
  private stuck = false;

  constructor(private readonly source: Source) {}

  get active(): boolean {
    return this.run !== undefined;
  }
  get qr(): string | undefined {
    return this.run?.qr;
  }
  /** The connection that shows the QR. */
  get socket(): WASocket | undefined {
    return this.run?.qr === undefined ? undefined : this.run.socket;
  }
  /** Somebody wants the QR or a code. */
  asked(): void {
    if (this.run) this.run.askedAt = this.source.clock.now();
  }
  view(): RelinkView | null {
    const { run } = this;
    if (!run)
      return this.source.isOut()
        ? { state: 'available', ended: this.ended }
        : null;
    if (run.linked) return { state: 'linking' };
    return { state: run.attempts > 1 ? 'offline' : 'waiting' };
  }

  start(): void {
    if (this.run) return;
    if (this.stuck)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'The last connection to pair did not end; stop and start the runtime',
      );
    if (!this.source.isOut())
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Only an account that WhatsApp says is out of the phone can be linked again. Nothing was changed; check status',
        { details: { reason: 'not-logged-out', next: 'status' } },
      );
    this.ended = null;
    this.run = {
      askedAt: this.source.clock.now(),
      attempts: 0,
      linked: false,
    };
    this.open(this.run);
    this.tell();
  }

  /** False when the phone has confirmed: then the account is linked. */
  async cancel(): Promise<boolean> {
    const { run } = this;
    if (run?.linked) return false;
    if (run) await this.finish(run, null);
    return true;
  }

  async stop(): Promise<void> {
    const { run } = this;
    this.run = undefined;
    if (run) await this.leave(run);
  }

  private tell(): void {
    this.source.changed(this.view());
  }

  private later(run: Run, delay: number, action: () => void): void {
    run.cancelTimer?.();
    run.cancelTimer = this.source.clock.schedule(() => {
      run.cancelTimer = undefined;
      if (this.run === run) action();
    }, delay);
  }

  private open(run: Run): void {
    const creds = initAuthCreds();
    let socket: WASocket;
    try {
      socket = this.source.connect(creds);
    } catch {
      void this.finish(run, 'socket-creation-failed');
      return;
    }
    run.socket = socket;
    let closed!: () => void;
    run.closed = new Promise((resolve) => (closed = resolve));
    const isCurrent = () => this.run === run && run.socket === socket;
    this.later(run, HANDSHAKE_TIMEOUT_MS, () => this.again(run, retryDelay));
    let stanza: string | undefined;
    // Before the SDK's own listener, which tells of the credentials.
    socket.ws.prependListener('CB:iq,,pair-success', (node: BinaryNode) => {
      stanza = node.attrs.id;
    });
    socket.ev.on('creds.update', (update) => {
      if (!isCurrent() || run.linked) return;
      Object.assign(creds, update);
      // A code that waits has the number that was typed, and no account.
      if (!creds.account || !creds.me) return;
      if (accountUser(creds.me.id) === this.source.number()) {
        run.linked = true;
        run.qr = undefined;
        this.later(run, PAIRED_CLOSE_MS, () => void this.connect(run));
        // The SDK tells of it before it answers, so without this WhatsApp links nothing.
        this.source.adopt(creds);
        this.tell();
      } else {
        refusePairing(socket, stanza);
        void this.finish(run, 'other-number');
      }
    });
    socket.ev.on('connection.update', (update) => {
      if (update.connection === 'close') closed();
      if (!isCurrent()) return;
      if (typeof update.qr === 'string' && !run.linked) {
        run.cancelTimer?.();
        run.attempts = 0;
        run.qr = update.qr;
        this.tell();
      }
      if (update.connection !== 'close') return;
      if (run.linked) return void this.connect(run);
      const code = disconnectCode(update.lastDisconnect?.error);
      if (reconnectDelay(code, 0) === undefined)
        void this.finish(run, disconnectReason(code));
      else this.again(run, (attempts) => reconnectDelay(code, attempts)!);
    });
  }

  private again(run: Run, delay: (attempts: number) => number): void {
    if (this.source.clock.now() - run.askedAt > UNSEEN_MS)
      return void this.finish(run, 'unattended');
    const wait = delay(run.attempts++);
    this.tell();
    void this.leave(run).then(
      () =>
        this.run === run && this.later(run, wait, () => void this.open(run)),
      () => this.fail(run),
    );
  }

  /** Ends the connection of this try, and waits until it is gone. */
  private async leave(run: Run): Promise<void> {
    const { socket, closed } = run;
    run.cancelTimer?.();
    run.qr = undefined;
    run.socket = undefined;
    if (!socket) return;
    try {
      const end = socket.end(new Error('Pairing ended'));
      await Promise.all([end, closed, transportClosed(socket.ws)]);
    } catch (error) {
      this.stuck = true;
      throw error;
    }
  }
  private fail(run: Run): void {
    if (this.run !== run) return;
    this.run = undefined;
    this.ended = 'socket-end-failed';
    this.tell();
  }

  private async finish(run: Run, ended: string | null): Promise<void> {
    try {
      await this.leave(run);
    } catch {
      return this.fail(run);
    }
    if (this.run !== run) return;
    this.run = undefined;
    this.ended = ended;
    this.tell();
  }

  private async connect(run: Run): Promise<void> {
    try {
      await this.leave(run);
    } catch {
      return this.fail(run);
    }
    if (this.run !== run) return;
    this.run = undefined;
    await this.source.reopen().catch(() => undefined);
  }
}

/**
 * Says no to WhatsApp in place of the SDK, whose answer is what links the device. Both calls do
 * their part at once: the refusal leaves, and with the connection closing the SDK cannot answer.
 */
function refusePairing(socket: WASocket, id: string | undefined): void {
  if (id)
    void socket
      .sendNode({
        tag: 'iq',
        attrs: { to: '@s.whatsapp.net', type: 'error', id },
        content: [
          { tag: 'error', attrs: { code: '500', text: 'internal-error' } },
        ],
      })
      .catch(() => undefined);
  void socket.end(new Error('Another number')).catch(() => undefined);
}
