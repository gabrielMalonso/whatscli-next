import { newKey } from '../actions/key.ts';
import { explain, refusalOf, unsentOf } from '../actions/refusals.ts';
import type { Act, BridgeEvent, Call, SendMedia } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import type { Selector } from '../conversation/address.ts';
import { asAsked, asSent, silent, trimmed } from '../conversation/mentions.ts';
import type { Words } from '../conversation/mentions.ts';
import type { Message } from '../conversation/message.ts';
import { unquotable } from '../conversation/quoted.ts';
import {
  isListed,
  outcomeOf,
  sentNames,
  tooLong,
} from '../conversation/writing.ts';
import type { KeyOf, Outgoing } from '../conversation/writing.ts';
import { record as fields } from '../json.ts';
import { text as string } from '../list/rows.ts';
import { Listeners } from '../listeners.ts';
import type { Voice } from '../recording/recordings.ts';
import { attach, describe, spoken, stuck, takesText } from './attached.ts';
import type { Attached, Camera, SentSticker } from './attached.ts';
import type { SentSound } from './sent.ts';

/** As many as WhatsApp takes at once. */
const most = 100;

/** Files chosen for a chat and not sent yet. They never move to another chat. */
export type Tray = {
  /** Another one each time a chat starts to get files. */
  readonly id: string;
  readonly items: readonly Attached[];
  /** How many are still being prepared. */
  readonly preparing: number;
  readonly problem: string | null;
  /** Whether both addresses of a person were one chat when the first one was chosen. */
  readonly joined: boolean;
};

/** A file on its way, shown in its chat until the runtime lists it. */
export type Shipment = Outgoing & {
  readonly file: Attached;
  readonly selector: Selector | null;
  /** Whole and uploaded can no longer be cancelled. */
  readonly step: 'queued' | 'sending' | 'whole' | 'done';
  /** The bytes that left, while `sending`. */
  readonly left: number;
  /** Why it was not sent, when that is proven. */
  readonly refusal: string | null;
  /** How it can be sent again, once it was refused. */
  readonly again: readonly Again[];
};
/** As it is, or a sticker as a picture alone. */
type Again = 'same' | 'without-sound';

/** Keeps a sticker that was sent for its message, which would bring it again. */
type Stuck = { keep: (messageId: string, blob: Blob) => void };

/** What is answered, and how to name it to the runtime. Null when it cannot be answered. */
type Answered = { message: Message; selector: Selector | null } | null;

/** Why what waits in a chat cannot leave now, or null. */
export const whyNotNow = (
  /** The two addresses of a person were one chat, and are not any more. */
  separated: boolean,
  online: boolean,
  quote: Answered,
  stays: string,
): string | null =>
  separated
    ? 'Os endereços desta pessoa mudaram. Confira para quem é e envie de novo.'
    : !online
      ? `Sem conexão com o WhatsApp. ${stays}`
      : quote && !quote.selector
        ? 'Esta mensagem não pode mais ser citada. Cancele a resposta.'
        : null;

/** What a refusal of the runtime leaves to try. It never sends a sticker without its sound by itself. */
const againAfter = (error: unknown): readonly Again[] => {
  switch (refusalOf(error)?.reason) {
    case 'sound-not-brought':
    case 'sound-unknown':
      return ['same', 'without-sound'];
    case 'unsupported-sound':
      return ['without-sound'];
    default:
      return ['same'];
  }
};

const reasonOf = (error: unknown): string | null => {
  const refusal = refusalOf(error);
  if (!refusal) return null;
  // The Rust side says these itself, in words for the person.
  const own = refusal.code.startsWith('SEND_')
    ? string(fields(error)?.message)
    : null;
  // It goes on from "Não enviada:".
  return own
    ? own[0]!.toLowerCase() + own.slice(1)
    : explain(refusal, 'o runtime recusou o arquivo.');
};

/** The files of one account: one goes at a time, and texts do not wait for them. */
export class Shipping extends Listeners {
  private readonly ship: SendMedia;
  private readonly act: Act;
  private readonly stop: (ticket: string) => void;
  private readonly call: Call;
  private readonly camera: Camera;
  private readonly giveBack: (account: string, item: Outgoing) => void;
  private readonly sound: SentSound | undefined;
  private readonly stuck: Stuck | undefined;
  private readonly account: string;
  private readonly now: () => number;
  private readonly trays = new Map<string, Tray>();
  private shipments: readonly Shipment[] = [];
  private adding = Promise.resolve();
  private running = false;
  private checking = false;
  private again = false;

  constructor(
    ports: {
      ship: SendMedia;
      /** For a sticker, whose file the runtime has. */
      act: Act;
      stop: (ticket: string) => void;
      call: Call;
      camera: Camera;
      /** Takes the text of a file that was given up. */
      giveBack: (account: string, item: Outgoing) => void;
      sound?: SentSound;
      stuck?: Stuck;
    },
    account: string,
    now: () => number = Date.now,
  ) {
    super();
    ({
      ship: this.ship,
      act: this.act,
      stop: this.stop,
      call: this.call,
      camera: this.camera,
      giveBack: this.giveBack,
      sound: this.sound,
      stuck: this.stuck,
    } = ports);
    this.account = account;
    this.now = now;
  }

  /** Whether a voice message is only here: it waits its turn, or was refused. */
  readonly keepsVoice = (): boolean =>
    this.shipments.some(
      ({ file, step, refusal }) =>
        file.voice !== null && (step !== 'done' || refusal !== null),
    );
  /** Whether one of a chat was refused, for the list to say so. */
  readonly refusedVoice = (jids: readonly string[]): boolean =>
    this.shipments.some(
      ({ file, from, refusal }) =>
        file.voice !== null && refusal !== null && jids.includes(from),
    );
  /** Where a voice message was refused. */
  readonly unsent = (): readonly string[] =>
    this.shipments.flatMap(({ file, from, refusal }) =>
      file.voice !== null && refusal !== null ? [from] : [],
    );
  /** Everything on its way, oldest first. The same array until something changes. */
  readonly outbox = (): readonly Shipment[] => this.shipments;
  readonly find = (key: string): Shipment | null =>
    this.shipments.find((item) => item.key === key) ?? null;
  readonly tray = (jid: string): Tray | null => this.trays.get(jid) ?? null;

  private set(jid: string, change: Partial<Tray>): void {
    const before = this.trays.get(jid);
    if (!before) return;
    const tray = { ...before, ...change };
    if (tray.items.length || tray.preparing || tray.problem)
      this.trays.set(jid, tray);
    else this.trays.delete(jid);
    this.tell();
  }

  /** Puts files in the tray of a chat, one after another. Nothing leaves. */
  add(
    jid: string,
    joined: boolean,
    files: readonly File[],
    as: 'media' | 'document',
    folders = 0,
  ): Promise<void> {
    const before = this.trays.get(jid);
    const taken = (before?.items.length ?? 0) + (before?.preparing ?? 0);
    const going = files.slice(0, Math.max(0, most - taken));
    if (!files.length && !folders) return this.adding;
    const id = before?.id ?? newKey();
    this.trays.set(jid, {
      id,
      items: before?.items ?? [],
      preparing: (before?.preparing ?? 0) + going.length,
      problem:
        [
          going.length < files.length &&
            `Vão no máximo ${most} arquivos de cada vez.`,
          folders > 0 && 'Uma pasta não pode ser enviada, só os arquivos dela.',
        ]
          .filter(Boolean)
          .join(' ') || null,
      joined: before?.joined ?? joined,
    });
    this.tell();
    // After what was chosen before, which can take longer: the order is the person's.
    this.adding = this.adding.then(() => this.prepare(jid, id, going, as));
    return this.adding;
  }

  private async prepare(
    jid: string,
    id: string,
    files: readonly File[],
    as: 'media' | 'document',
  ): Promise<void> {
    for (const file of files) {
      const ready = await attach(file, as, this.camera);
      const tray = this.trays.get(jid);
      // It was given up meanwhile.
      if (tray?.id !== id) {
        if (typeof ready !== 'string') this.drop(ready);
        return;
      }
      const preparing = tray.preparing - 1;
      this.set(
        jid,
        typeof ready === 'string'
          ? {
              preparing,
              problem: [tray.problem, ready].filter(Boolean).join(' '),
            }
          : {
              preparing,
              items: [...tray.items, ready],
            },
      );
    }
  }

  remove(jid: string, id: string): void {
    const items = this.trays.get(jid)?.items ?? [];
    for (const file of items) if (file.id === id) this.drop(file);
    this.set(jid, {
      items: items.filter((file) => file.id !== id),
      problem: null,
    });
  }

  dismiss(jid: string): void {
    this.set(jid, { problem: null });
  }

  empty(jid: string): void {
    for (const file of this.trays.get(jid)?.items ?? []) this.drop(file);
    this.trays.delete(jid);
    this.tell();
  }

  private drop({ picture }: Attached): void {
    if (picture) this.camera.dropUrl(picture.url);
  }

  /** Whether what the tray of a chat holds can leave now. If not, the tray says why. */
  ready(
    jid: string,
    joined: boolean,
    online: boolean,
    quote: Answered,
    words: Words,
  ): boolean {
    const tray = this.trays.get(jid);
    if (!tray?.items.length || tray.preparing) return false;
    // First, because it is said only once.
    const problem =
      whyNotNow(
        tray.joined && !joined,
        online,
        quote,
        'Os arquivos continuam aqui.',
      ) ??
      (tooLong(asSent(words).text)
        ? 'O texto é longo demais para uma mensagem. Divida o texto.'
        : null);
    if (problem) this.set(jid, { problem, joined });
    return !problem;
  }

  /**
   * Sends what the tray of a chat holds, in order, with the text in the first file that takes
   * one. Returns whether something went out.
   */
  send(
    jid: string,
    joined: boolean,
    online: boolean,
    quote: Answered,
    words = silent,
  ): boolean {
    if (!this.ready(jid, joined, online, quote, words)) return false;
    const { items } = this.trays.get(jid)!;
    this.trays.delete(jid);
    this.queue(jid, joined, items, quote, words);
    return true;
  }

  /** Sends a voice message, which was already heard to be of this chat. */
  speak(jid: string, joined: boolean, voice: Voice, quote: Answered): void {
    this.queue(jid, joined, [spoken(voice)], quote, silent);
  }

  /** Sends a sticker, and returns the key it has in its chat. The text and the files stay. */
  stick(
    jid: string,
    joined: boolean,
    sticker: SentSticker,
    quote: Answered,
  ): string {
    const file = stuck(sticker, (blob) => this.camera.toUrl(blob));
    this.queue(jid, joined, [file], quote, silent);
    return this.shipments.at(-1)!.key;
  }

  private queue(
    jid: string,
    joined: boolean,
    items: Tray['items'],
    quote: Answered,
    words: Words,
  ): void {
    const captioned = items.findIndex(takesText);
    const at = Math.floor(this.now() / 1000);
    this.shipments = [
      ...this.shipments,
      ...items.map((file, index): Shipment => {
        // Only the first one answers.
        const answered = index === 0 ? quote : null;
        return {
          key: newKey(),
          jid: answered?.message.jid ?? jid,
          from: jid,
          writtenFor: jid,
          joined,
          ...(index === captioned ? trimmed(words) : silent),
          quote: answered?.message ?? null,
          selector: answered?.selector ?? null,
          at,
          state: 'sending',
          messageId: null,
          file,
          step: 'queued',
          left: 0,
          refusal: null,
          again: ['same'],
        };
      }),
    ];
    for (const { key } of this.shipments.slice(-items.length))
      this.sound?.leaves(key);
    this.tell();
    void this.run();
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    for (let next; (next = this.shipments.find(isQueued));)
      await this.deliver(next);
    this.running = false;
  }

  /** Asks once. Only a failure that proves that nothing was sent can be tried again. */
  private async deliver(item: Shipment): Promise<void> {
    const { key, quote, selector } = item;
    try {
      const answer = await this.ask(item);
      this.update(key, { step: 'done' });
      this.learn(key, fields(answer));
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.code === 'CANCELLED') return this.discard(key);
      if (
        quote &&
        selector &&
        refusal?.code === 'PRECONDITION_FAILED' &&
        !refusal.reason
      ) {
        // The runtime names no reason when it refuses the quote itself.
        this.update(key, { quote: null, selector: null });
        return this.refuse(
          key,
          `${unquotable(quote)}. “Tentar de novo” envia sem a resposta.`,
        );
      }
      const reason = reasonOf(error);
      if (reason) return this.refuse(key, reason, againAfter(error));
      this.update(key, { step: 'done', state: 'uncertain' });
      // The runtime may have finished it, and its change was heard before this failure.
      await this.check();
    }
  }

  private ask(item: Shipment): Promise<unknown> {
    const { key, jid, file, selector } = item;
    const to = { key, jid, ...(selector ? { quote: selector } : {}) };
    if (file.kind === 'sticker') {
      // Nothing of it leaves from here, so it can no longer be cancelled.
      this.update(key, { step: 'whole' });
      return this.act(this.account, {
        command: 'send-sticker',
        sticker: file.sha256,
        ...(file.sound === 'left-out' ? { withoutSound: true } : {}),
        ...to,
      });
    }
    this.update(key, { step: 'sending' });
    return this.ship(
      this.account,
      key,
      { ...to, ...describe(file, asAsked(item)) },
      file.blob,
      (progress) => {
        // It comes apart from the answer, so also after it.
        if (this.find(key)?.step === 'done') return;
        this.update(
          key,
          typeof progress === 'number' ? { left: progress } : { step: 'whole' },
        );
      },
    );
  }

  private update(key: string, change: Partial<Shipment>): void {
    this.shipments = this.shipments.map((item) =>
      item.key === key ? { ...item, ...change } : item,
    );
    this.tell();
  }

  private refuse(
    key: string,
    refusal: string,
    again: readonly Again[] = ['same'],
  ): void {
    this.update(key, { step: 'done', state: 'refused', refusal, again });
  }

  private learn(key: string, record: Record<string, unknown> | null): void {
    const refusal = unsentOf(record);
    if (refusal)
      return this.refuse(key, explain(refusal, 'o runtime recusou o arquivo.'));
    const state = outcomeOf(record);
    this.sound?.learned(this.account, key, state);
    const before = this.find(key);
    if (!before) return;
    const messageId = string(record?.messageId) ?? before.messageId;
    if (before.file.kind === 'sticker' && messageId !== null)
      this.stuck?.keep(messageId, before.file.blob);
    if (state !== before.state || messageId !== before.messageId)
      this.update(key, { state, messageId });
  }

  /** Gives up what waits or is leaving. What is whole there goes on. */
  cancel(key: string): void {
    const item = this.find(key);
    if (item?.step === 'queued') this.discard(key);
    else if (item?.step === 'sending') this.stop(key);
  }

  /** Sends again, as a new one, what is proven not to have left. */
  retry(key: string, how: Again = 'same'): void {
    const item = this.find(key);
    if (item?.state !== 'refused' || !item.again.includes(how)) return;
    const { file } = item;
    const again = newKey();
    this.sound?.leaves(again);
    this.shipments = [
      ...this.shipments.filter((other) => other !== item),
      {
        ...item,
        key: again,
        file:
          how === 'without-sound' && file.kind === 'sticker'
            ? { ...file, sound: 'left-out' }
            : file,
        at: Math.floor(this.now() / 1000),
        state: 'sending',
        step: 'queued',
        left: 0,
        refusal: null,
        messageId: null,
      },
    ];
    this.tell();
    void this.run();
  }

  /** Forgets one that waits, was cancelled, or was refused. Its text goes back to the box. */
  discard(key: string): void {
    const item = this.find(key);
    this.forget((item) => item.key === key);
    if (item?.text) this.giveBack(this.account, item);
  }

  private forget(wanted: (item: Shipment) => boolean): void {
    const gone = this.shipments.filter(wanted);
    if (!gone.length) return;
    for (const { file } of gone) this.drop(file);
    this.shipments = this.shipments.filter((item) => !gone.includes(item));
    this.tell();
  }

  /** Forgets what the runtime lists by now, given the messages of a chat, newest first. */
  listed(
    jids: readonly string[],
    messages: readonly Message[],
    keyOf: KeyOf,
  ): void {
    const known = sentNames(messages, keyOf);
    const oldest = messages.at(-1)?.timestamp ?? -Infinity;
    this.forget(
      (item) =>
        jids.includes(item.jid) &&
        item.step === 'done' &&
        (isListed(item, known) || (item.state === 'sent' && item.at < oldest)),
    );
  }

  /** The account changed: a file without an answer may have one now. It only reads. */
  async check(): Promise<void> {
    this.again = true;
    if (this.checking) return;
    this.checking = true;
    while (this.again) {
      this.again = false;
      try {
        for (const { key, state } of this.shipments)
          if (state === 'uncertain') {
            const command = { command: 'request', key } as const;
            this.learn(key, fields(await this.call(this.account, command)));
          }
      } catch {
        // The next change asks again. Until then it is still not confirmed.
      }
    }
    this.checking = false;
  }
}

const isQueued = ({ step }: Shipment): boolean => step === 'queued';

/** One for each account, so no file of one can reach another. */
export class Shippings {
  private readonly accounts = new Map<string, Shipping>();
  private readonly ports: ConstructorParameters<typeof Shipping>[0];

  /** Holds the closing of the app: a voice message is nowhere else, unlike a file. */
  private readonly hold: (waits: boolean) => void;
  private kept = false;

  constructor(
    ports: ConstructorParameters<typeof Shipping>[0],
    hold: (waits: boolean) => void,
  ) {
    this.ports = ports;
    this.hold = hold;
  }

  /** Whether closing the app would lose a voice message. */
  readonly holds = (): boolean => this.kept;

  of(account: string): Shipping {
    const known = this.accounts.get(account);
    if (known) return known;
    const shipping = new Shipping(this.ports, account);
    this.accounts.set(account, shipping);
    shipping.subscribe(() => {
      const kept = [...this.accounts.values()].some((one) => one.keepsVoice());
      if (kept !== this.kept) this.hold((this.kept = kept));
    });
    return shipping;
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.accounts.get(event.account)?.check();
  };
}
