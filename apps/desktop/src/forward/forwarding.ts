import type { Act, ActionCommand, BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import type { Doing, Doings } from '../actions/doing.ts';
import { newKey } from '../actions/key.ts';
import { explain, refusalOf } from '../actions/refusals.ts';
import type { Message } from '../conversation/message.ts';
import { isLid, isPn, writable } from '../conversation/address.ts';
import type { Selector } from '../conversation/address.ts';
import { record as fields } from '../json.ts';
import type { ChatRow } from '../list/rows.ts';

/** As many chats at once as WhatsApp takes. */
export const mostChats = 5;

/** One exact message, and the chat that stores it. */
export type Source = Selector & { jid: string };
export type Recipient = Pick<ChatRow, 'jid' | 'title'>;

const words = new Set(['conversation', 'extendedTextMessage']);
const files = new Set([
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'documentMessage',
]);

/**
 * How the runtime finds this message to send it again, or null when it would refuse: it takes
 * text, photos, videos, audio and documents, and nothing that can be seen only once.
 */
export function forwardable(message: Message): Source | null {
  const { jid, id, fromMe, participant, status, contentType } = message;
  const type = contentType ?? '';
  const group = jid.endsWith('@g.us');
  if (
    !id ||
    !writable(jid) ||
    message.deletion ||
    message.stubType ||
    message.edit ||
    // Refused by WhatsApp, or on its way. A group never reports that it left.
    (fromMe && (status === 0 || (status === 1 && !group))) ||
    !(
      (words.has(type) && message.text) ||
      (files.has(type) && message.media && !message.media.viewOnce)
    )
  )
    return null;
  return {
    jid,
    id,
    fromMe,
    ...(group &&
    !fromMe &&
    participant &&
    (isPn(participant) || isLid(participant))
      ? { participant }
      : {}),
  };
}

type End =
  { state: 'done' } | { state: 'unknown' } | { state: 'no'; why: string };

/** What a runtime recorded for a key. Without a record nothing is known. */
function endOf(answer: unknown): End {
  const record = fields(answer);
  if (record?.notSent)
    return { state: 'no', why: 'o arquivo não subiu para o WhatsApp.' };
  return record?.attempt === 'sdk-returned' ||
    record?.acceptance === 'server-ack'
    ? { state: 'done' }
    : { state: 'unknown' };
}

/**
 * What one account forwards. Each chat gets an action of its own, asked once, in order; what
 * came of each is said, and one without a known end is never sent again.
 */
export class Forwarding {
  private readonly act: Act;
  private readonly call: Call;
  private readonly account: string;
  private readonly doing: Doing;
  /** What nobody knows yet, by its key: whom it was for, and the warning on screen. */
  private readonly doubts = new Map<
    string,
    { name: string; unsaid: string; said: string }
  >();
  private line: Promise<void> = Promise.resolve();
  private waiting = 0;
  private checking = false;

  constructor(act: Act, call: Call, account: string, doing: Doing) {
    this.act = act;
    this.call = call;
    this.account = account;
    this.doing = doing;
  }

  /** Sends the message to each chat, and after it the text, when there is one. */
  send(source: Source, chats: readonly Recipient[], text: string): void {
    this.waiting++;
    this.doing.during('Encaminhando…');
    this.line = this.line.then(async () => {
      const done: string[] = [];
      for (const { jid, title } of chats)
        if (await this.one(source, jid, `“${title}”`, text.trim()))
          done.push(title);
      if (!--this.waiting) this.doing.during(null);
      if (done.length)
        this.doing.confirm(`Encaminhada para ${done.join(', ')}`);
    });
  }

  private async one(
    source: Source,
    jid: string,
    name: string,
    text: string,
  ): Promise<boolean> {
    // What was written is not lost: the warning keeps it until it is closed.
    const unsaid = text && ` O que você escreveu não foi enviado: “${text}”`;
    const key = newKey();
    const end = await this.ask({ command: 'forward', key, jid, source });
    if (end.state === 'no') {
      this.doing.warn(`Não encaminhada para ${name}: ${end.why}${unsaid}`);
      return false;
    }
    if (end.state === 'unknown') {
      const said = `Sem confirmação ao encaminhar para ${name}. Confira no celular.${unsaid}`;
      this.doing.warn(said);
      this.doubts.set(key, { name, unsaid, said });
      // Its end can have been told before the failure was.
      await this.check();
      return false;
    }
    if (!text) return true;
    const after = await this.ask({ command: 'send', key: newKey(), jid, text });
    if (after.state === 'done') return true;
    this.doing.warn(
      after.state === 'no'
        ? `Encaminhada para ${name}, mas o que você escreveu não foi: ${after.why} “${text}”`
        : `Encaminhada para ${name}, mas sem confirmação do que você escreveu. Confira no celular.`,
    );
    return false;
  }

  /** Asks once. */
  private async ask(command: ActionCommand): Promise<End> {
    try {
      return endOf(await this.act(this.account, command));
    } catch (error) {
      const refusal = refusalOf(error);
      return refusal
        ? { state: 'no', why: explain(refusal, 'o runtime recusou o pedido.') }
        : { state: 'unknown' };
    }
  }

  /** The account changed: what had no answer may have one now. It only reads. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const [key, { name, unsaid, said }] of this.doubts) {
        const end = endOf(
          await this.call(this.account, { command: 'request', key }),
        );
        if (end.state === 'unknown') continue;
        this.doubts.delete(key);
        this.doing.withdraw(said);
        if (end.state === 'no')
          this.doing.warn(`Não encaminhada para ${name}: ${end.why}${unsaid}`);
        else if (unsaid) this.doing.warn(`Encaminhada para ${name}.${unsaid}`);
        else this.doing.confirm(`Encaminhada para ${name}`);
      }
    } catch {
      // The next change asks again. Until then it is still not confirmed.
    } finally {
      this.checking = false;
    }
  }
}

/** One for each account, so nothing goes from one to another. */
export class Forwardings {
  private readonly accounts = new Map<string, Forwarding>();
  private readonly act: Act;
  private readonly call: Call;
  private readonly doings: Doings;

  constructor(act: Act, call: Call, doings: Doings) {
    this.act = act;
    this.call = call;
    this.doings = doings;
  }

  of(account: string): Forwarding {
    let forwarding = this.accounts.get(account);
    if (!forwarding) {
      forwarding = new Forwarding(
        this.act,
        this.call,
        account,
        this.doings.of(account),
      );
      this.accounts.set(account, forwarding);
    }
    return forwarding;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.accounts.get(event.account)?.check();
  };
}
