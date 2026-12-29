import { isChange } from '../bridge.ts';
import type { Act, ActionCommand, BridgeEvent, Call } from '../bridge.ts';
import { record as fields } from '../json.ts';
import type { Pending, PendingChange, Pendings } from '../list/pending.ts';
import { pageSize } from '../list/pages.ts';
import { readPage, text as string } from '../list/rows.ts';
import type { ChatRow } from '../list/rows.ts';
import { Texts } from '../list/sayings.ts';
import { isRecorded } from './doing.ts';
import type { About } from '../toasts/toasts.ts';
import type { Doing, Doings } from './doing.ts';
import { newKey } from './key.ts';
import { explain, refusalOf } from './refusals.ts';
import type { Refusal } from './refusals.ts';

export type Mark = 'archive' | 'mark-read';
type Command = Extract<ActionCommand, { command: Mark | 'pin' }>;
/** What each one changes in the lists. */
const kinds = {
  archive: 'archived',
  'mark-read': 'unread',
  pin: 'pinned',
} as const satisfies Record<Command['command'], PendingChange['kind']>;

/** What is known of a change besides what it does to the rows. */
type Asked = {
  /** As in "Não deu para arquivar “Ana”". */
  verb: string;
  title: string;
  /** What the word says, as in "Conversa arquivada". */
  done: string;
  /** Takes back the word that says it was done. */
  retract: () => void;
  /** The runtime has it, and goes on trying by itself. */
  queued: boolean;
  /** Nobody asked for it, so nothing is said of it, also when it did not happen. */
  quiet: boolean;
};

/**
 * Archives, marks and pins the chats of one account. These three show at once, before the runtime
 * says anything (decision of the owner, 2026-12-29, only for them): `Pending` has them over every
 * list. Here each is asked once, with a key of its own, and followed to its end. One that did not
 * happen goes from the lists, and the app says why.
 */
export class Marking {
  private readonly account: string;
  private readonly act: Act;
  private readonly call: Call;
  private readonly doing: Doing;
  private readonly pending: Pending;
  /** Reads again what is on screen of the account. */
  private readonly reread: () => void;
  private readonly onWaiting: () => void;
  private readonly texts: Texts;
  private readonly asked = new Map<string, Asked>();
  /**
   * What waits for its turn. One at a time, so that none overtakes another: an unpin makes room
   * for the pin after it. A runtime from before the queue takes a second for each.
   */
  private readonly line: Command[] = [];
  private asking = false;
  private checking = false;
  private again = false;

  constructor(
    account: string,
    { act, call, doings, pendings, reread }: Around,
    onWaiting: () => void = () => {},
  ) {
    this.account = account;
    this.act = act;
    this.call = call;
    this.doing = doings.of(account);
    this.pending = pendings.of(account);
    this.reread = () => reread(account);
    this.onWaiting = onWaiting;
    this.texts = new Texts((command) => call(account, command));
    this.pending.onOvertaken = (change) => this.overtaken(change);
    this.pending.onRows = (rows) => this.newer(rows);
  }

  /** Whether closing the app now would leave something without being asked. */
  get waiting(): boolean {
    return this.line.some(({ key }) => this.asked.get(key)?.quiet !== true);
  }

  /**
   * Archives a chat, marks it read, or the reverse, only if nothing arrived after what the
   * row showed when its menu opened, or its button was clicked. It can be undone for a moment,
   * under the same condition, also while it is on its way.
   */
  mark(
    chat: ChatRow,
    command: Mark,
    value: boolean,
    online: boolean,
    /** The chat as its list has it by then: a menu can be from before a message. */
    now: () => ChatRow | undefined,
    undoes = false,
  ): void {
    const { jid, title, latestIncoming } = chat;
    if (latestIncoming === undefined) return;
    const state = value ? 'lida' : 'não lida';
    const [verb, done] =
      command === 'mark-read'
        ? [`marcar “${title}” como ${state}`, `Marcada como ${state}`]
        : value
          ? [`arquivar “${title}”`, 'Conversa arquivada']
          : [`desarquivar “${title}”`, 'Conversa desarquivada'];
    const newest = now()?.latestIncoming;
    // Not for a moment may it hide what is new.
    if (newest !== undefined && newest !== latestIncoming)
      return this.explain(verb, 'archived', {
        code: '',
        reason: 'newer-incoming',
      });
    // Nobody said whether the chat was read, so there is nothing to go back to.
    const undoable =
      !undoes && (command === 'archive' || chat.unread === value);
    this.start(
      {
        command,
        key: newKey(),
        jid,
        value,
        ifLatestIncoming: latestIncoming,
        allowUnavailable: true,
        queued: true,
      },
      chat,
      online,
      verb,
      done,
      // The bridge knows whether there is a connection by then.
      undoable
        ? () => this.mark(chat, command, !value, true, now, true)
        : undefined,
    );
  }

  /**
   * Reads the open chat, whose newest message the person has just seen: see `Seen`. It goes as
   * the marks above, once and with the same guard, but without a word.
   */
  saw(chat: ChatRow): void {
    const { jid, latestIncoming } = chat;
    if (latestIncoming === undefined) return;
    this.outdate(chat, ['unread']);
    this.ask(
      {
        command: 'mark-read',
        key: newKey(),
        jid,
        value: true,
        ifLatestIncoming: latestIncoming,
        allowUnavailable: true,
        queued: true,
      },
      chat,
      { verb: '', done: '', retract: () => {}, quiet: true },
    );
  }

  /** Pins a chat at the top of the list, or unpins it, which can be undone for a moment. */
  pin(chat: ChatRow, value: boolean, online: boolean): void {
    this.start(
      { command: 'pin', key: newKey(), jid: chat.jid, value, queued: true },
      chat,
      online,
      `${value ? 'fixar' : 'desafixar'} “${chat.title}”`,
      value ? 'Conversa fixada' : 'Conversa desafixada',
      value ? undefined : () => this.pin(chat, true, true),
    );
  }

  private start(
    command: Command,
    chat: ChatRow,
    online: boolean,
    verb: string,
    done: string,
    undo: (() => void) | undefined,
  ): void {
    if (!online)
      return this.doing.fail(
        `Não deu para ${verb}: sem conexão com o WhatsApp.`,
      );
    this.outdate(chat, Object.values(kinds));
    const about: About = {
      what: kinds[command.command],
      ids: chat.jids,
      // A pin does not mind a new message.
      incoming: command.command === 'pin' ? undefined : chat.latestIncoming,
    };
    this.ask(command, chat, {
      verb,
      done,
      retract: this.doing.confirm(done, { undo, name: chat.title, about }),
      quiet: false,
    });
  }

  /** What is asked of a chat now takes the place of what was said of it, and of its "Desfazer". */
  private outdate({ jids }: ChatRow, of: readonly About['what'][]): void {
    this.doing.outdate(
      ({ what, ids }) =>
        of.includes(what) && ids.some((jid) => jids.includes(jid)),
    );
  }

  /** The runtime takes nothing back in a chat where a message came since. */
  private newer(rows: readonly ChatRow[]): void {
    this.doing.outdate(
      ({ ids, incoming }) =>
        incoming !== undefined &&
        rows.some(
          ({ jids, latestIncoming }) =>
            latestIncoming !== undefined &&
            latestIncoming !== incoming &&
            jids.some((jid) => ids.includes(jid)),
        ),
    );
  }

  /** On screen at once, and in line for the runtime. */
  private ask(
    command: Command,
    chat: ChatRow,
    words: Pick<Asked, 'verb' | 'done' | 'retract' | 'quiet'>,
  ): void {
    const { key, value } = command;
    const kind = kinds[command.command];
    this.pending.ask({
      key,
      kind,
      value: kind === 'unread' ? !value : value,
      chat,
    });
    // What it took the place of is of no interest any more, whatever becomes of it.
    for (const old of this.asked.keys())
      if (!this.pending.waiting(old)) this.asked.delete(old);
    this.asked.set(key, { ...words, title: chat.title, queued: false });
    this.line.push(command);
    if (this.asking) this.onWaiting();
    else void this.askAll();
  }

  private async askAll(): Promise<void> {
    this.asking = true;
    for (let next; (next = this.line.shift());) {
      this.onWaiting();
      // Another one took its place meanwhile: only the last is asked.
      if (this.pending.waiting(next.key)) await this.askOne(next);
    }
    this.asking = false;
  }

  private async askOne(command: Command): Promise<void> {
    const { key } = command;
    let answer: Record<string, unknown> | null;
    try {
      answer = fields(await this.act(this.account, command));
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) this.failed(key, refusal);
      // It can have it, and then goes on by itself.
      else this.learn(key, await this.recordOf(key).catch(() => null));
      return;
    }
    const late = fields(answer?.feedback)?.latestIncomingChanged === true;
    this.learn(
      key,
      command.command === 'pin' ? answer : fields(answer?.request),
      late,
    );
    // It can have ended before the answer was here, and then nothing else tells.
    if (this.asked.get(key)?.queued)
      this.recordOf(key).then(
        (record) => this.learn(key, record),
        // The next change of the account asks again.
        () => {},
      );
  }

  private async recordOf(key: string): Promise<Record<string, unknown> | null> {
    return fields(await this.call(this.account, { command: 'request', key }));
  }

  /** What the runtime recorded for a key, or null when it has nothing. */
  private learn(
    key: string,
    record: Record<string, unknown> | null,
    late = false,
  ): void {
    const asked = this.asked.get(key);
    if (!asked) return;
    const queue = fields(record?.queue);
    if (queue?.status === 'queued') asked.queued = true;
    // Without a queue alone, nothing is proven: WhatsApp has to have the change.
    else if (
      queue?.status === 'observed' ||
      (!queue && record && isRecorded(record))
    )
      this.done(key, asked, late);
    else
      this.failed(
        key,
        queue && {
          code: '',
          reason:
            queue.status === 'superseded' ? 'superseded' : string(queue.reason),
        },
      );
  }

  private done(key: string, asked: Asked, late: boolean): void {
    this.asked.delete(key);
    const change = this.pending.waiting(key);
    if (!change) return;
    this.pending.settle(key);
    // A message can have come with the end of it, in a page that was asked for just before.
    this.reread();
    if (late && !change.overtaken && !asked.quiet) {
      asked.retract();
      this.doing.warn(
        `${asked.done}, mas chegou mensagem nova depois: “${asked.title}”.`,
      );
    }
  }

  /** It did not happen, or without a refusal nobody knows. The chat goes back to what it is. */
  private failed(key: string, refusal: Refusal | null): void {
    const asked = this.asked.get(key);
    this.asked.delete(key);
    const change = this.pending.waiting(key);
    // The one that took its place is what the person wants now.
    if (!asked || !change) return;
    // Said already, and it stays in sight until the lists have it again.
    if (change.overtaken) this.pending.settle(key);
    else {
      this.pending.drop(key);
      asked.retract();
      if (!asked.quiet) this.explain(asked.verb, change.kind, refusal);
    }
    this.reread();
  }

  private explain(
    verb: string,
    kind: PendingChange['kind'],
    refusal: Refusal | null,
  ): void {
    if (refusal?.reason === 'too-many-pinned') this.doing.showFull();
    else if (!refusal)
      this.doing.warn(`Sem confirmação ao ${verb}. Confira no celular.`);
    else {
      // The request is right, so a runtime that finds it wrong does not know it yet.
      const old = kind === 'pinned' && refusal.code === 'INVALID_ARGUMENT';
      const why = explain(
        refusal,
        old ? 'atualize o runtime desta conta.' : 'o runtime recusou o pedido.',
      );
      this.doing.fail(`Não deu para ${verb}: ${why}`);
    }
  }

  /** The chat is in sight again. What the runtime says later of the change adds nothing. */
  private overtaken({ key, kind }: PendingChange): void {
    const asked = this.asked.get(key);
    if (!asked || asked.quiet) return;
    asked.retract();
    const back = kind === 'archived' ? 'voltou' : 'segue não lida';
    this.doing.warn(`“${asked.title}” ${back}: chegou mensagem nova.`);
  }

  /** The person turned the account off or took it out: nothing of it waits here any more. */
  forget(): void {
    this.doing.outdate(() => true);
    this.asked.clear();
    this.line.length = 0;
    this.pending.clear();
    this.onWaiting();
  }

  /** The account changed: what waits may have ended, or a message may have come. It only reads. */
  async check(): Promise<void> {
    this.again = true;
    if (this.checking) return;
    this.checking = true;
    // Only a change that came meanwhile, such as the connection, asks for one more round.
    while (this.again) {
      this.again = false;
      try {
        for (const key of this.pending.keys)
          if (this.asked.get(key)?.queued)
            this.learn(key, await this.recordOf(key));
        await this.lookForNew();
      } catch {
        // The next change asks again. Until then it is still on its way.
      }
    }
    this.checking = false;
  }

  /**
   * While a change waits, the runtime lists its chat as asked for, also when a message came
   * meanwhile. That chat is then among the newest of all.
   */
  private async lookForNew(): Promise<void> {
    if (!this.pending.hidesNew) return;
    const { turn } = this.pending;
    const data = await this.texts.page({
      command: 'chats',
      limit: pageSize,
      offset: 0,
      include: ['contact', 'last-message'],
      withMessages: true,
    });
    this.pending.seen(readPage(data).rows, turn);
  }
}

type Around = {
  act: Act;
  call: Call;
  doings: Doings;
  pendings: Pendings;
  reread: (account: string) => void;
};

/** One for each account. */
export class Markings {
  private readonly accounts = new Map<string, Marking>();
  private readonly around: Around;
  private readonly setWaiting: (waiting: boolean) => void;
  private told = false;

  /** `setWaiting` is as that of `Doings`. */
  constructor(around: Around, setWaiting: (waiting: boolean) => void) {
    this.around = around;
    this.setWaiting = setWaiting;
  }

  of(account: string): Marking {
    let marking = this.accounts.get(account);
    if (!marking) {
      marking = new Marking(account, this.around, () => this.tell());
      this.accounts.set(account, marking);
    }
    return marking;
  }

  private tell(): void {
    const waits = [...this.accounts.values()].some(({ waiting }) => waiting);
    if (waits === this.told) return;
    this.told = waits;
    this.setWaiting(waits);
  }

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'state' && event.status === 'inactive')
      this.forget(event.account);
    else if (isChange(event)) void this.accounts.get(event.account)?.check();
  };

  readonly forget = (account: string): void =>
    this.accounts.get(account)?.forget();
}
