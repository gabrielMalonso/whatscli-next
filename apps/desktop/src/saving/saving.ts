import { isRecorded } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import { newKey } from '../actions/key.ts';
import { isUnreached } from '../actions/refusals.ts';
import type { Call, ContactSeen } from '../bridge.ts';
import { record } from '../json.ts';
import { Listeners } from '../listeners.ts';
import { text } from '../list/rows.ts';
import { oneLine } from '../list/text.ts';
import { confirmed } from '../panel/someone.ts';

type Written = {
  firstName: string;
  lastName: string;
  /** Null while nobody knows whether it is in the phone. */
  onPhone: boolean | null;
};
export type SavingView = Written & {
  /** With `+` and only digits. */
  number: string;
  /** Whether they are in the contacts already. */
  saved: boolean;
  /** Whether WhatsApp said how it has them. */
  read: boolean;
  /** `unsure` once nobody knows whether WhatsApp has it, and `done` when it can close. */
  state: 'open' | 'saving' | 'unsure' | 'done';
  problem: string | null;
};

export const offline = 'Sem conexão com o WhatsApp.';
const unconfirmed = 'O WhatsApp não confirmou.';
const changed = 'O contato mudou em outro aparelho. Confira.';
const there = 'Este número já está nos contatos. Confira.';
const refused = 'O WhatsApp não aceitou. Nada mudou.';
const reasons: Record<string, string> = {
  'connection-not-open': offline,
  'contacts-not-read': 'Não deu para ler os contatos do WhatsApp.',
  'unknown-contact-fields': 'Este contato só muda pelo celular.',
  'saved-without-number': 'Este contato só muda pelo celular.',
  NO_ANSWER: 'Não deu para saber agora.',
  'number-not-confirmed': 'O WhatsApp não confirmou este número.',
  'own-number': 'Este é o número desta conta.',
  'mapping-conflict': 'O número deste contato está em conflito.',
};

/** Why it is not known how WhatsApp has the contact. The bridge has words for its own failures. */
function whyNotRead(
  error: unknown,
  otherwise = reasons['contacts-not-read']!,
): string {
  const failure = record(error);
  const code = text(failure?.code) ?? '';
  if (code === 'PRECONDITION_FAILED') return offline;
  // The request is right, so this runtime does not know it.
  if (code === 'INVALID_ARGUMENT') return 'Esta conta precisa ser atualizada.';
  return reasons[code] ?? ((code && text(failure?.message)) || otherwise);
}

function readSeen(answer: unknown): ContactSeen {
  const { saved, firstName, lastName, onPhone } = record(answer) ?? {};
  if (saved === false) return { saved };
  if (
    saved !== true ||
    typeof firstName !== 'string' ||
    typeof lastName !== 'string' ||
    (typeof onPhone !== 'boolean' && onPhone !== null)
  )
    throw new Error('Not a contact');
  return { saved, firstName, lastName, onPhone };
}

const whole = ({ firstName, lastName }: Omit<Written, 'onPhone'>): string =>
  oneLine(`${firstName} ${lastName}`);
const apart = (name: string | null): Omit<Written, 'onPhone'> => {
  const [firstName = '', ...others] = oneLine(name ?? '').split(' ');
  return { firstName, lastName: others.join(' ') };
};
const isSame = (one: ContactSeen, other: ContactSeen): boolean =>
  one.saved && other.saved
    ? one.firstName === other.firstName &&
      one.lastName === other.lastName &&
      one.onPhone === other.onPhone
    : one.saved === other.saved;

/**
 * A person of one account who is being saved in its contacts, or changed there. What the person
 * wrote stays through any failure, but for a contact that another device changed meanwhile: then
 * it shows as it is now. Each click asks once, with a key of its own.
 */
export class Saving extends Listeners {
  private readonly call: Call;
  private readonly doing: Doing;
  private readonly account: string;
  private jid: string;
  /** The name they are saved with, as far as the app knew when it opened. */
  private readonly name: string | null;
  private readonly guess: Omit<Written, 'onPhone'>;
  private readonly onSaved: (jid: string) => void;
  private seen: ContactSeen | null = null;
  private reading: Promise<ContactSeen> | null = null;
  /** What the person wrote, over what is there. */
  private written: Partial<Written> = {};
  /** Each one that was asked for and nobody confirmed. */
  private readonly tried: ContactSeen[] = [];
  private state: SavingView['state'] = 'open';
  private problem: string | null = null;
  private view: SavingView;
  /** Whether the window is there to say what became of it. */
  private shown = true;

  constructor(
    call: Call,
    doing: Doing,
    {
      account,
      jid,
      name,
      profile,
      onSaved,
    }: {
      account: string;
      /** Of the number. */
      jid: string;
      /** What they are saved as, or null. */
      name: string | null;
      /** What they call themselves, or somebody does. */
      profile: string | null;
      /** The names of who is at this address must be read again. */
      onSaved: (jid: string) => void;
    },
  ) {
    super();
    this.call = call;
    this.doing = doing;
    this.account = account;
    this.jid = jid;
    this.name = name;
    this.guess = apart(name ?? profile);
    this.onSaved = onSaved;
    this.view = this.now();
  }

  readonly snapshot = (): SavingView => this.view;

  private now(): SavingView {
    const { seen, written, state, problem } = this;
    const saved = seen ? seen.saved : this.name !== null;
    return {
      number: `+${this.jid.split('@')[0]!}`,
      ...this.guess,
      // A new one goes to the phone too, unless the person says not to.
      onPhone: saved ? null : true,
      ...(seen?.saved ? seen : {}),
      ...written,
      saved,
      read: seen !== null,
      state,
      problem,
    };
  }

  private set(state: SavingView['state'], problem: string | null = null): void {
    this.state = state;
    this.problem = problem;
    this.view = this.now();
    this.tell();
  }

  /** What the person writes, until it is saved. */
  write(part: Partial<Written>): void {
    if (this.state === 'saving' || this.state === 'done') return;
    this.written = { ...this.written, ...part };
    this.set('open');
  }

  /** The window is there, or no longer. */
  readonly show = (shown: boolean): void => {
    this.shown = shown;
  };

  private ask(): Promise<ContactSeen> {
    const command = { command: 'saved-contact', jid: this.jid } as const;
    this.reading ??= this.call(this.account, command)
      .then(readSeen)
      .finally(() => (this.reading = null));
    return this.reading;
  }

  /**
   * How WhatsApp has them, unless it is known. Asked for as the window opens, and as the
   * connection comes back.
   */
  async read(): Promise<void> {
    if (this.problem === offline)
      this.set(this.state, this.state === 'unsure' ? unconfirmed : null);
    if (this.seen) return;
    try {
      const seen = await this.ask();
      // Whoever saves meanwhile compares it with what was on the screen.
      if (this.shown && this.state === 'open') this.learn(seen);
    } catch (error) {
      if (this.state === 'open') this.set('open', whyNotRead(error));
    }
  }

  /** Whether they are saved with the name that the app knew, or not, as it thought. */
  private isKnown(seen: ContactSeen): boolean {
    const name = this.name === null ? null : oneLine(this.name);
    return (seen.saved ? whole(seen) : null) === name;
  }

  /** The first time that it is known how they are. */
  private learn(seen: ContactSeen): void {
    const { written, view } = this;
    if (Object.keys(written).length && !this.isKnown(seen))
      return this.renew(seen);
    // The same name can be told apart in another place: the two halves stay together.
    if (written.firstName !== undefined || written.lastName !== undefined)
      this.written = {
        ...written,
        firstName: view.firstName,
        lastName: view.lastName,
      };
    this.seen = seen;
    this.set('open');
  }

  /** Shows them as they are now, in place of what was written, which is not saved over it. */
  private renew(seen: ContactSeen, why = changed): void {
    this.seen = seen;
    this.written = {};
    this.end('open', why);
  }

  /** It did not end well: said in the window, or at the foot of the app when it is gone. */
  private end(state: 'open' | 'unsure', problem: string): void {
    this.set(state, problem);
    if (this.shown) return;
    const said = `Contato não salvo: ${problem}`;
    if (state === 'open') this.doing.fail(said);
    else this.doing.warn(`Contato: ${problem} Confira no celular.`);
  }

  async save(): Promise<void> {
    const { firstName, lastName, state, onPhone } = this.view;
    const names = { firstName: firstName.trim(), lastName: lastName.trim() };
    if (state === 'saving' || state === 'done' || !names.firstName) return;
    // What is on the screen is what is saved, whatever comes meanwhile.
    this.written = {
      ...names,
      ...(onPhone === null ? {} : { onPhone }),
    };
    const { seen: before } = this;
    this.set('saving');
    let was = before;
    if (!was || this.tried.length)
      try {
        was = await this.ask();
      } catch (error) {
        return this.end(this.unended(), whyNotRead(error));
      }
    const arrived = this.isOurs(was);
    if (!arrived && !(before ? isSame(was, before) : this.isKnown(was)))
      return this.renew(was);
    this.seen = was;
    const wanted = {
      saved: true as const,
      ...names,
      onPhone: this.written.onPhone ?? (was.saved ? was.onPhone : true),
    };
    // While one that says something else can still arrive, this goes after it.
    if (isSame(was, wanted) && this.tried.every((one) => isSame(one, was)))
      return this.finish(arrived);
    let { answer, refusal } = await this.put(wanted, was);
    // Nothing was written: WhatsApp has to confirm the number first.
    if (refusal?.reason === 'recipient-not-observed') {
      let now: ContactSeen;
      try {
        now = await this.confirm(was);
      } catch (error) {
        const why = whyNotRead(error, reasons['number-not-confirmed']);
        return this.end(this.unended(), why);
      }
      if (!isSame(now, was))
        return this.renew(now, now.saved ? there : changed);
      ({ answer, refusal } = await this.put(wanted, was));
    }
    if (answer && isRecorded(answer)) return this.finish(true);
    if (!refusal) {
      this.tried.push(wanted);
      return this.end('unsure', unconfirmed);
    }
    if (refusal.reason !== 'contact-changed')
      return this.end(
        this.unended(),
        isUnreached(refusal)
          ? offline
          : (reasons[refusal.reason ?? ''] ??
              (this.tried.length ? unconfirmed : refused)),
      );
    try {
      const now = await this.ask();
      // It was only one from before that came late: what was written stays.
      if (this.isOurs(now)) return this.end('unsure', unconfirmed);
      this.renew(now);
    } catch (error) {
      // What was read before is old, so the next one is refused again, or reads first.
      this.end(this.unended(), whyNotRead(error));
    }
  }

  /** Asks for it once, with a key of its own. */
  private async put(
    { firstName, lastName, onPhone }: Written,
    was: ContactSeen,
  ): ReturnType<Doing['attempt']> {
    this.doing.hold(true);
    const ended = await this.doing.attempt({
      command: 'save-contact',
      key: newKey(),
      jid: this.jid,
      firstName,
      lastName,
      onPhone,
      was,
    });
    this.doing.hold(false);
    return ended;
  }

  /**
   * Asks WhatsApp whether the number is of somebody, only for a click on "Salvar" and once. It can
   * write the number in another way: that one is saved, and how it is there comes back.
   */
  private async confirm(was: ContactSeen): Promise<ContactSeen> {
    const phone = `+${this.jid.split('@')[0]!}`;
    const jid = await confirmed(this.call, this.account, phone);
    if (!jid) throw { code: 'number-not-confirmed' };
    if (jid === `${this.account}@s.whatsapp.net`) throw { code: 'own-number' };
    if (jid === this.jid) return was;
    this.jid = jid;
    return this.ask();
  }

  /** Whether it is how one that nobody confirmed left them, and not another device. */
  private isOurs(seen: ContactSeen): boolean {
    return this.tried.some((one) => isSame(seen, one));
  }

  /** How a failure ends: one from before can still arrive. */
  private unended(): 'open' | 'unsure' {
    return this.tried.length ? 'unsure' : 'open';
  }

  private finish(isNew: boolean): void {
    this.set('done');
    if (!isNew) return;
    this.onSaved(this.jid);
    this.doing.confirm('Contato salvo');
  }
}
