import type { Act, ActionCommand, BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import type { Doing, Doings } from '../actions/doing.ts';
import { newKey } from '../actions/key.ts';
import { explain, refusalOf, unsentOf } from '../actions/refusals.ts';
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
  'stickerMessage',
]);

/**
 * How the runtime finds this message to send it again, or null when it would refuse: it takes
 * text, photos, videos, audio, documents and stickers that are not in Lottie, and nothing that can be seen only once.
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
  const refusal = unsentOf(record);
  if (refusal)
    return {
      state: 'no',
      why: explain(refusal, 'o runtime recusou o pedido.'),
    };
  return record?.attempt === 'sdk-returned' ||
    record?.acceptance === 'server-ack'
    ? { state: 'done' }
    : { state: 'unknown' };
}

/** Messages to one chat that nobody knows whether they arrived, and the notice about them. */
type Doubt = {
  name: string;
  /** How many were for the chat, the known ones too. */
  total: number;
  keys: Set<string>;
  /** Some of the others were refused. */
  refused: boolean;
  /** What was written and did not go, for the notice. */
  unsaid: string;
  said: string;
};

/** "2 de 3", for several messages to one chat. */
const some = (count: number, total: number): string =>
  total > 1 ? ` ${count} de ${total}` : '';

const notSent = (
  count: number,
  { name, total }: Pick<Doubt, 'name' | 'total'>,
  why: string,
): string =>
  total > 1
    ? `${count} de ${total} não ${count > 1 ? 'foram encaminhadas' : 'foi encaminhada'} para ${name}: ${why}`
    : `Não encaminhada para ${name}: ${why}`;

/**
 * What one account forwards. Each message to each chat is an action of its own, asked once,
 * in order; what came of it is said, and one without a known end is never sent again.
 */
export class Forwarding {
  private readonly act: Act;
  private readonly call: Call;
  private readonly account: string;
  private readonly doing: Doing;
  private readonly doubts = new Set<Doubt>();
  private line: Promise<void> = Promise.resolve();
  /** How many sendings have chats that were not asked for yet, or whose end is not known. */
  waiting = 0;
  private checking = false;
  private again = false;

  private readonly changed: () => void;

  constructor(
    act: Act,
    call: Call,
    account: string,
    doing: Doing,
    changed: () => void,
  ) {
    this.act = act;
    this.call = call;
    this.account = account;
    this.doing = doing;
    this.changed = changed;
  }

  /** Sends the messages to each chat, and after them the text, when there is one. */
  send(
    sources: readonly Source[],
    chats: readonly Recipient[],
    text: string,
  ): void {
    this.waiting++;
    this.changed();
    this.doing.during('Encaminhando…');
    this.line = this.line.then(async () => {
      const done: string[] = [];
      for (const { jid, title } of chats)
        if (await this.toOne(sources, jid, `“${title}”`, text.trim()))
          done.push(title);
      if (!--this.waiting) this.doing.during(null);
      this.changed();
      if (done.length)
        this.doing.confirm(
          `${sources.length > 1 ? `${sources.length} encaminhadas` : 'Encaminhada'} para ${done.join(', ')}`,
        );
    });
  }

  /** Returns whether everything was sent. */
  private async toOne(
    sources: readonly Source[],
    jid: string,
    name: string,
    text: string,
  ): Promise<boolean> {
    const total = sources.length;
    const keys = new Set<string>();
    const refused: string[] = [];
    for (const source of sources) {
      const key = newKey();
      const end = await this.ask({ command: 'forward', key, jid, source });
      if (end.state === 'no') refused.push(end.why);
      else if (end.state === 'unknown') keys.add(key);
    }
    if (refused.length || keys.size) {
      // What was written is not lost: the last notice keeps it until it is closed.
      const unsaid = text && ` O que você escreveu não foi enviado: “${text}”`;
      this.refuse(refused, { name, total }, keys.size ? '' : unsaid);
      if (keys.size) {
        const doubt = {
          name,
          total,
          keys,
          refused: refused.length > 0,
          unsaid,
          said: '',
        };
        this.doubts.add(doubt);
        this.wonder(doubt);
        // Its end can have been told before the failure was.
        await this.check();
      }
      return false;
    }
    if (!text) return true;
    const after = await this.ask({ command: 'send', key: newKey(), jid, text });
    if (after.state === 'done') return true;
    const went = total > 1 ? 'Encaminhadas' : 'Encaminhada';
    this.doing.warn(
      after.state === 'no'
        ? `${went} para ${name}, mas o que você escreveu não foi: ${after.why} “${text}”`
        : `${went} para ${name}, mas sem confirmação do que você escreveu. Confira no celular.`,
      after.state === 'no',
    );
    return false;
  }

  /** One notice for each reason. */
  private refuse(
    reasons: readonly string[],
    chat: Pick<Doubt, 'name' | 'total'>,
    unsaid: string,
  ): void {
    const different = [...new Set(reasons)];
    for (const [index, why] of different.entries()) {
      const count = reasons.filter((item) => item === why).length;
      const last = index === different.length - 1;
      const more = last ? unsaid : '';
      this.doing.fail(`${notSent(count, chat, why)}${more}`, more !== '');
    }
  }

  private wonder(doubt: Doubt): void {
    const { name, total, keys, unsaid } = doubt;
    doubt.said = `Sem confirmação ao encaminhar${some(keys.size, total)} para ${name}. Confira no celular.${unsaid}`;
    this.doing.warn(doubt.said, unsaid !== '');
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
    this.again = true;
    if (this.checking) return;
    this.checking = true;
    while (this.again) {
      this.again = false;
      try {
        for (const doubt of this.doubts) await this.settle(doubt);
      } catch {
        // The next change asks again. Until then it is still not confirmed.
      }
    }
    this.checking = false;
  }

  private async settle(doubt: Doubt): Promise<void> {
    const ends = new Map<string, End>();
    for (const key of doubt.keys) {
      const end = endOf(
        await this.call(this.account, { command: 'request', key }),
      );
      if (end.state !== 'unknown') ends.set(key, end);
    }
    if (!ends.size) return;
    for (const key of ends.keys()) doubt.keys.delete(key);
    this.doing.withdraw(doubt.said);
    const { name, total, keys, unsaid } = doubt;
    const refused = [...ends.values()].flatMap((end) =>
      end.state === 'no' ? [end.why] : [],
    );
    doubt.refused ||= refused.length > 0;
    this.refuse(refused, doubt, keys.size ? '' : unsaid);
    if (keys.size) return this.wonder(doubt);
    this.doubts.delete(doubt);
    if (refused.length) return;
    const done = doubt.refused
      ? `O resto foi encaminhado para ${name}`
      : `Encaminhada${total > 1 ? 's' : ''} para ${name}`;
    if (unsaid) this.doing.warn(`${done}.${unsaid}`, true);
    else this.doing.confirm(done);
  }
}

/** One for each account, so nothing goes from one to another. */
export class Forwardings {
  private readonly accounts = new Map<string, Forwarding>();
  private readonly act: Act;
  private readonly call: Call;
  private readonly doings: Doings;
  private readonly setWaiting: (waiting: boolean) => void;

  /** `setWaiting` says whether closing the app now would leave something without being sent. */
  constructor(
    act: Act,
    call: Call,
    doings: Doings,
    setWaiting: (waiting: boolean) => void,
  ) {
    this.act = act;
    this.call = call;
    this.doings = doings;
    this.setWaiting = setWaiting;
  }

  of(account: string): Forwarding {
    let forwarding = this.accounts.get(account);
    if (!forwarding) {
      forwarding = new Forwarding(
        this.act,
        this.call,
        account,
        this.doings.of(account),
        () =>
          this.setWaiting(
            [...this.accounts.values()].some(({ waiting }) => waiting > 0),
          ),
      );
      this.accounts.set(account, forwarding);
    }
    return forwarding;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.accounts.get(event.account)?.check();
  };
}
