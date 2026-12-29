import type { Act, ActionCommand, PinDuration } from '../bridge.ts';
import { isLid, selectorIn, writable } from '../conversation/address.ts';
import type { ChatAddress, Selector } from '../conversation/address.ts';
import { pinKey } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { record as fields } from '../json.ts';
import type { ChatRow } from '../list/rows.ts';
import { newKey } from './key.ts';
import { explain, refusalOf } from './refusals.ts';
import type { Refusal } from './refusals.ts';

// The rules and words below come from the CLI's terminal interface: apps/tui/src/tui-model.ts.

/** The emoji WhatsApp offers first, in the form phones send. */
export const quickEmoji = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;
/** How long the runtime waits for WhatsApp to accept a change to a message before it answers. */
const ackMs = 5000;
/** Later, the devices of the others can ignore it, so the runtime refuses. */
const deletionMs = 2 * 24 * 60 * 60 * 1000;
/** As on every device of WhatsApp, which ignores a later one. */
const editionMs = 15 * 60 * 1000;
const confirmedMs = 2500;
/** Longer, for whoever wants it undone. */
const undoMs = 6000;

/** Content that acts on another message, or that nobody reads as one. */
const unreactable = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'pollUpdateMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'secretEncryptedMessage',
]);

/** The same emoji with or without its presentation selector. */
export const sameEmoji = (a: string | null, b: string | null): boolean =>
  a?.replaceAll('\ufe0f', '') === b?.replaceAll('\ufe0f', '');

/**
 * The exact selector of a message the runtime could react to, else null. One stored under a
 * number known to continue in a LID takes none: devices would look for it under the LID.
 */
export function reactable(
  message: Message,
  chat: ChatAddress,
): Selector | null {
  const { jid, fromMe, participant, status, contentType } = message;
  const group = jid.endsWith('@g.us');
  if (
    contentType === null ||
    unreactable.has(contentType) ||
    // Refused by WhatsApp, or on its way. A group never reports that it left.
    (fromMe && (status === 0 || (status === 1 && !group))) ||
    (group && !fromMe && !participant)
  )
    return null;
  const person =
    participant !== null &&
    !participant.endsWith('@g.us') &&
    writable(participant);
  return selectorIn(message, chat, group && !fromMe && person);
}

/** A message that can be deleted here, and whether also for everyone. */
export type Deletable = { target: Selector; everyone: boolean };

/**
 * The exact selector of a message for what is recorded only on the account's own devices, else
 * null. They find it under either address of the person.
 */
function recordable(message: Message, chat: ChatAddress): Selector | null {
  const { jid, fromMe, participant } = message;
  if (!chat.jids.includes(jid)) return null;
  // The runtime names the author of another person's group message only by LID.
  if (jid.endsWith('@g.us') && !fromMe && !isLid(participant ?? ''))
    return null;
  return reactable(message, { ...chat, jids: [jid], movedOn: () => false });
}

export function deletable(
  message: Message,
  chat: ChatAddress,
  now = Date.now(),
): Deletable | null {
  const { fromMe, timestamp } = message;
  const target = timestamp ? recordable(message, chat) : null;
  return (
    target && {
      target,
      everyone:
        fromMe &&
        now - timestamp! * 1000 <= deletionMs &&
        reactable(message, chat) !== null,
    }
  );
}

/** The exact selector of a message that can be starred or unstarred here, else null. */
export const starrable = recordable;

const written = new Set(['conversation', 'extendedTextMessage']);
const captioned = new Set(['imageMessage', 'videoMessage']);

/** The exact selector of an own text or caption that WhatsApp still lets change, else null. */
export function editable(
  message: Message,
  chat: ChatAddress,
  now = Date.now(),
): Selector | null {
  const { fromMe, text, forwarded, timestamp, media } = message;
  const type = message.contentType ?? '';
  return fromMe &&
    text &&
    !forwarded &&
    (written.has(type) || (captioned.has(type) && !media?.viewOnce)) &&
    timestamp &&
    now - timestamp * 1000 <= editionMs
    ? reactable(message, chat)
    : null;
}

export type Mark = 'archive' | 'mark-read';
/** What is being done to a message, in the words that show in it. */
export type Change =
  | 'Apagando…'
  | 'Editando…'
  | 'Favoritando…'
  | 'Desfavoritando…'
  | 'Fixando…'
  | 'Desafixando…';
/** A message and how the runtime names it. */
export type Named = { message: Message; target: Selector };

/**
 * What was written for a message and did not go, or null, and whether others may see an edit
 * that was not confirmed. The text of that one is not offered again.
 */
export type Unsaved = { text: string | null; uncertain: boolean };

/** The server has the account's own record of it. */
const isRecorded = ({ appStateResponse }: Record<string, unknown>): boolean =>
  fields(appStateResponse)?.status === 'version-matched';

/** The server took what goes to everyone. */
const isAccepted = ({ acceptance }: Record<string, unknown>): boolean =>
  acceptance === 'server-ack';

/** The reactions and marks of one account. Each is asked once, and nothing shows as done before the runtime says so. */
export class Doing {
  private readonly act: Act;
  private readonly account: string;
  private readonly onWaiting: () => void;
  /** How many deletions and stars have messages that can still wait for their turn. */
  waiting = 0;
  private readonly listeners = new Set<() => void>();
  /** What each message is being reacted with, by its key; null removes. */
  private reactions: ReadonlyMap<string, string | null> = new Map();
  /** What is being done to messages, by their key. */
  private changes: ReadonlyMap<string, Change> = new Map();
  /** Edits that did not surely go, by message, and the text each was for. */
  private readonly drafts = new Map<
    string,
    Unsaved & { over: string | null }
  >();
  /** Pins and unpins that were not confirmed, by `pinKey`. */
  private readonly unsurePins = new Map<
    string,
    { jid: string; value: boolean }
  >();
  private readonly marking = new Set<string>();
  private said: { readonly text: string; readonly undo?: () => void } | null =
    null;
  private busy: string | null = null;
  private noRoom = false;
  private troubles: readonly string[] = [];

  constructor(act: Act, account: string, onWaiting = () => {}) {
    this.act = act;
    this.account = account;
    this.onWaiting = onWaiting;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** The same map until something changes. */
  readonly reacting = (): ReadonlyMap<string, string | null> => this.reactions;
  readonly changing = (): ReadonlyMap<string, Change> => this.changes;
  /** Only while the message still has the text it was for. */
  unsaved({ key, text }: Message): Unsaved | null {
    const draft = this.drafts.get(key);
    return draft?.over === text ? draft! : null;
  }
  /** What was just done, which passes by itself, or what is being done. */
  readonly word = (): string | null => this.said?.text ?? this.busy;
  /** What takes back what `word` says, when something does. */
  readonly undo = (): (() => void) | null => this.said?.undo ?? null;
  /** WhatsApp keeps no more pinned chats than there are, until the owner closes that. */
  readonly full = (): boolean => this.noRoom;
  readonly closeFull = (): void => {
    this.noRoom = false;
    this.changed();
  };
  /** What was refused or not confirmed. Each stays until the owner closes them. */
  readonly problems = (): readonly string[] => this.troubles;

  readonly dismiss = (): void => {
    this.troubles = [];
    this.changed();
  };

  readonly warn = (text: string): void => {
    // Last, also when it was there already.
    this.troubles = [...this.troubles.filter((item) => item !== text), text];
    this.changed();
  };

  /** It is no longer true. */
  readonly withdraw = (text: string): void => {
    this.troubles = this.troubles.filter((item) => item !== text);
    this.changed();
  };

  /** Something that takes a while, until null. */
  readonly during = (text: string | null): void => {
    this.busy = text;
    this.changed();
  };

  /** Says what was done. Its `undo` can be asked once: the word goes with the click. */
  readonly confirm = (text: string, undo?: () => void): void => {
    const word = undo
      ? {
          text,
          undo: () => {
            this.said = null;
            this.changed();
            undo();
          },
        }
      : { text };
    this.said = word;
    this.changed();
    setTimeout(
      () => {
        if (this.said !== word) return;
        this.said = null;
        this.changed();
      },
      undo ? undoMs : confirmedMs,
    );
  };

  /** Asks once. Says why when nothing was done, or that nobody knows. */
  private async ask(
    command: ActionCommand,
    verb: string,
    unconfirmed: string,
    /** What else to say when it was refused, or null when that is said elsewhere. */
    refused: (refusal: Refusal) => string | null = () => '',
  ): Promise<Record<string, unknown> | null> {
    try {
      return fields(await this.act(this.account, command)) ?? {};
    } catch (error) {
      const refusal = refusalOf(error);
      const more = refusal ? refused(refusal) : '';
      if (more === null) return null;
      // The request is right, so a runtime that finds it wrong does not know it yet.
      const old =
        ['pin', 'pin-message', 'delete', 'edit', 'star'].includes(
          command.command,
        ) && refusal?.code === 'INVALID_ARGUMENT';
      const why =
        refusal &&
        explain(
          refusal,
          old
            ? 'atualize o runtime desta conta.'
            : 'o runtime recusou o pedido.',
        );
      this.warn(why ? `Não deu para ${verb}: ${why}${more}` : unconfirmed);
      return null;
    }
  }

  private setChange(keys: readonly string[], change: Change | null): void {
    const changes = new Map(this.changes);
    for (const key of keys)
      if (change) changes.set(key, change);
      else changes.delete(key);
    this.changes = changes;
    this.changed();
  }

  private setReaction(key: string, emoji: string | null | undefined): void {
    const reactions = new Map(this.reactions);
    if (emoji === undefined) reactions.delete(key);
    else reactions.set(key, emoji);
    this.reactions = reactions;
    this.changed();
  }

  /**
   * Reacts, or removes the reaction with null. The bubble changes only when the runtime
   * reports it, which `reread` waits for. One message has one reaction on its way at a time,
   * so none overtakes another.
   */
  async react(
    message: Message,
    target: Selector,
    emoji: string | null,
    online: boolean,
    reread: (key: string) => Promise<void>,
  ): Promise<void> {
    const { key, jid } = message;
    const verb = emoji === null ? 'remover a reação' : 'reagir';
    if (this.reactions.has(key))
      return this.warn(
        'A reação anterior a esta mensagem ainda está a caminho.',
      );
    if (!online)
      return this.warn(`Não deu para ${verb}: sem conexão com o WhatsApp.`);
    this.setReaction(key, emoji);
    const unconfirmed = 'Sem confirmação ao reagir. Confira no celular.';
    const answer = await this.ask(
      {
        command: 'react',
        key: newKey(),
        jid,
        target,
        ...(emoji === null ? { remove: true } : { emoji }),
        waitAckMs: ackMs,
      },
      verb,
      unconfirmed,
    );
    if (answer && answer.acceptance !== 'server-ack') this.warn(unconfirmed);
    // The accepted reaction and the end of the pending one show together.
    await reread(key);
    this.setReaction(key, undefined);
  }

  /** Whether a change of the chat can start. One at a time, so that none overtakes another. */
  private begins({ jids, title }: ChatRow, verb: string, online: boolean) {
    // The row of a person can take the other address meanwhile.
    if (jids.some((item) => this.marking.has(item)))
      this.warn(`A mudança anterior de “${title}” ainda está a caminho.`);
    else if (!online)
      this.warn(`Não deu para ${verb}: sem conexão com o WhatsApp.`);
    else {
      for (const item of jids) this.marking.add(item);
      // What it could take back may no longer be the last change.
      this.said = null;
      this.changed();
      return true;
    }
    return false;
  }

  /**
   * Pins a chat at the top of the list, or unpins it, which can be undone for a moment. `ended`
   * hears when something may have changed.
   */
  async pin(
    chat: ChatRow,
    value: boolean,
    online: boolean,
    ended: () => void,
  ): Promise<void> {
    const { jid, jids, title } = chat;
    const verb = `${value ? 'fixar' : 'desafixar'} “${title}”`;
    if (!this.begins(chat, verb, online)) return;
    const unconfirmed = `Sem confirmação ao ${verb}. Confira no celular.`;
    const answer = await this.ask(
      { command: 'pin', key: newKey(), jid, value },
      verb,
      unconfirmed,
      ({ reason }) => {
        if (reason !== 'too-many-pinned') return '';
        this.noRoom = true;
        this.changed();
        return null;
      },
    );
    for (const item of jids) this.marking.delete(item);
    if (answer) {
      if (!isRecorded(answer)) this.warn(unconfirmed);
      else if (value) this.confirm('Conversa fixada');
      else
        // The bridge knows whether there is a connection by then.
        this.confirm(
          'Conversa desafixada',
          () => void this.pin(chat, true, true, ended),
        );
    }
    ended();
  }

  /**
   * Asks the same for each message, one at a time and once. Each stays as it is, with a mark,
   * until the runtime reports what came of it, which `reread` waits for. Returns those that it
   * was done to.
   */
  private async forEach(
    messages: readonly Named[],
    { change, verb, online }: { change: Change; verb: string; online: boolean },
    reread: (key: string) => Promise<void>,
    command: (named: Named) => ActionCommand,
    accepted: (answer: Record<string, unknown>) => boolean,
    /** Told of each that nobody knows whether it was done. */
    onUnsure: (named: Named) => void = () => {},
  ): Promise<Named[]> {
    if (!online) {
      this.warn(`Não deu para ${verb}: sem conexão com o WhatsApp.`);
      return [];
    }
    const mine = messages.filter(
      ({ message }) => !this.changes.has(message.key),
    );
    this.setChange(
      mine.map(({ message }) => message.key),
      change,
    );
    const unconfirmed = `Sem confirmação ao ${verb}. Confira no celular.`;
    const done: Named[] = [];
    this.waiting++;
    this.onWaiting();
    for (const named of mine) {
      const { key } = named.message;
      let refused = false;
      const answer = await this.ask(command(named), verb, unconfirmed, () => {
        refused = true;
        return '';
      });
      if (answer && accepted(answer)) done.push(named);
      else if (!refused) {
        onUnsure(named);
        if (answer) this.warn(unconfirmed);
      }
      await reread(key);
      this.setChange([key], null);
    }
    this.waiting--;
    this.onWaiting();
    return done;
  }

  async delete(
    messages: readonly Named[],
    whom: 'everyone' | 'me',
    online: boolean,
    reread: (key: string) => Promise<void>,
  ): Promise<void> {
    const everyone = whom === 'everyone';
    const { length } = await this.forEach(
      messages,
      { change: 'Apagando…', verb: 'apagar', online },
      reread,
      ({ message: { jid }, target }) => ({
        command: 'delete',
        key: newKey(),
        jid,
        target,
        for: whom,
        ...(everyone ? { waitAckMs: ackMs } : {}),
      }),
      everyone ? isAccepted : isRecorded,
    );
    // These leave nothing in their place.
    if (!everyone && length)
      this.confirm(
        length === 1
          ? 'Mensagem apagada para mim'
          : `${length} mensagens apagadas para mim`,
      );
  }

  /** Pins a message for everyone in the chat, or unpins it without a duration. */
  async pinMessage(
    named: Named,
    duration: PinDuration | null,
    online: boolean,
    reread: (key: string) => Promise<void>,
    /** The pinned one that gives it its place, which has to be out before. */
    over: Named | null = null,
  ): Promise<void> {
    const busy = [named, over].some(
      (one) => one && this.changes.has(one.message.key),
    );
    if (busy)
      return this.warn(
        'A mudança anterior de uma destas mensagens ainda está a caminho.',
      );
    const set = (one: Named, duration: PinDuration | null) =>
      this.forEach(
        [one],
        {
          change: duration ? 'Fixando…' : 'Desafixando…',
          verb: `${duration ? 'fixar' : 'desafixar'} a mensagem`,
          online,
        },
        reread,
        ({ message: { jid }, target }) => ({
          command: 'pin-message',
          key: newKey(),
          jid,
          target,
          value: duration !== null,
          ...(duration && { duration }),
          waitAckMs: ackMs,
        }),
        isAccepted,
        ({ message }) =>
          this.unsurePins.set(pinKey(message), {
            jid: message.jid,
            value: duration !== null,
          }),
      );
    // What was asked stays undone, and the word says why.
    if (over) {
      // Nothing else is done to it meanwhile, or the other would leave for nothing.
      const { key } = named.message;
      this.setChange([key], 'Fixando…');
      const { length } = await set(over, null);
      this.setChange([key], null);
      if (!length) return;
    }
    if ((await set(named, duration)).length)
      this.confirm(duration ? 'Mensagem fixada' : 'Mensagem desafixada');
    else if (over) this.warn('A mensagem mais antiga já foi desafixada.');
  }

  /** Whether that was asked for the message and nobody knows if it was done: not again, then. */
  isUnsurePin(message: Message, value: boolean): boolean {
    return this.unsurePins.get(pinKey(message))?.value === value;
  }

  /** The runtime said which messages of a chat are pinned, which can prove what was asked. */
  pinsSeen(jids: readonly string[], pinned: ReadonlySet<string>): void {
    for (const [key, { jid, value }] of this.unsurePins)
      if (jids.includes(jid) && pinned.has(key) === value)
        this.unsurePins.delete(key);
  }

  /** Stars the messages, or unstars them, which can be undone for a moment. Nobody else knows. */
  async star(
    messages: readonly Named[],
    value: boolean,
    online: boolean,
    reread: (key: string) => Promise<void>,
  ): Promise<void> {
    const [change, verb, done] = value
      ? (['Favoritando…', 'favoritar', 'favoritada'] as const)
      : (['Desfavoritando…', 'desfavoritar', 'desfavoritada'] as const);
    const starred = await this.forEach(
      messages,
      { change, verb, online },
      reread,
      ({ message: { jid }, target }) => ({
        command: 'star',
        key: newKey(),
        jid,
        target,
        value,
      }),
      isRecorded,
    );
    const { length } = starred;
    if (length)
      this.confirm(
        length === 1 ? `Mensagem ${done}: 1` : `Mensagens ${done}s: ${length}`,
        // The bridge knows whether there is a connection by then.
        () => void this.star(starred, !value, true, reread),
      );
  }

  /**
   * Puts another text in an own message, asked once. The message keeps its old text, with a mark,
   * until the runtime reports the new one, which `reread` waits for.
   */
  async edit(
    message: Message,
    target: Selector,
    /** `typed` has names where `text` has the numbers of who it mentions. */
    { text, typed }: { text: string; typed: string },
    online: boolean,
    reread: (key: string) => Promise<void>,
  ): Promise<void> {
    const { key, jid } = message;
    if (this.changes.has(key)) return;
    const uncertain = this.unsaved(message)?.uncertain ?? false;
    const keep = (draft: Unsaved) =>
      this.drafts.set(key, { ...draft, over: message.text });
    if (!online) {
      keep({ text, uncertain });
      return this.warn('Não deu para editar: sem conexão com o WhatsApp.');
    }
    this.setChange([key], 'Editando…');
    const unconfirmed = 'Sem confirmação ao editar. Confira no celular.';
    // Until it is refused, it may have gone.
    keep({ text: null, uncertain: true });
    const answer = await this.ask(
      {
        command: 'edit',
        key: newKey(),
        jid,
        target,
        text,
        waitAckMs: ackMs,
      },
      'editar',
      unconfirmed,
      ({ reason }) => {
        keep({ text, uncertain });
        // The menu no longer offers to go on from there.
        return reason === 'too-old-to-edit'
          ? ` O que você escreveu: “${typed}”`
          : '';
      },
    );
    if (answer?.acceptance === 'server-ack') this.drafts.delete(key);
    else if (answer) this.warn(unconfirmed);
    await reread(key);
    this.setChange([key], null);
  }

  /**
   * Archives a chat, marks it read, or the reverse, only if nothing arrived after what the
   * row showed when its menu opened, or its button was clicked. It can be undone for a moment,
   * under the same condition. `ended` hears when something may have changed.
   */
  async mark(
    chat: ChatRow,
    command: Mark,
    value: boolean,
    online: boolean,
    ended: () => void = () => {},
    undoes = false,
  ): Promise<void> {
    const { jid, jids, title, latestIncoming } = chat;
    if (latestIncoming === undefined) return;
    const state = value ? 'lida' : 'não lida';
    const named = `“${title}”`;
    const [verb, done] =
      command === 'mark-read'
        ? [`marcar ${named} como ${state}`, `marcada como ${state}`]
        : value
          ? [`arquivar ${named}`, 'arquivada']
          : [`desarquivar ${named}`, 'desarquivada'];
    if (!this.begins(chat, verb, online)) return;
    const unconfirmed = `Sem confirmação ao ${verb}. Confira no celular.`;
    const answer = await this.ask(
      {
        command,
        key: newKey(),
        jid,
        value,
        ifLatestIncoming: latestIncoming,
      },
      verb,
      unconfirmed,
    );
    for (const item of jids) this.marking.delete(item);
    if (!answer) return ended();
    if (fields(answer.request)?.attempt !== 'sdk-returned')
      this.warn(unconfirmed);
    else if (fields(answer.feedback)?.latestIncomingChanged === true)
      this.warn(`Conversa ${named} ${done}, mas chegou mensagem nova depois.`);
    // Nobody said whether the chat was read, so there is nothing to go back to.
    else if (undoes || (command === 'mark-read' && chat.unread !== value))
      this.confirm(`Conversa ${done}`);
    else
      this.confirm(
        `Conversa ${done}`,
        // The bridge knows whether there is a connection by then.
        () => void this.mark(chat, command, !value, true, ended, true),
      );
    ended();
  }
}

/** One for each account. */
export class Doings {
  private readonly accounts = new Map<string, Doing>();
  private readonly act: Act;
  private readonly setWaiting: (waiting: boolean) => void;

  /** `setWaiting` says whether closing the app now would leave something without being asked. */
  constructor(act: Act, setWaiting: (waiting: boolean) => void = () => {}) {
    this.act = act;
    this.setWaiting = setWaiting;
  }

  of(account: string): Doing {
    const known = this.accounts.get(account);
    if (known) return known;
    const doing = new Doing(this.act, account, () =>
      this.setWaiting(
        [...this.accounts.values()].some(({ waiting }) => waiting > 0),
      ),
    );
    this.accounts.set(account, doing);
    return doing;
  }
}
