import type { Act, ActionCommand } from '../bridge.ts';
import { selectorIn, writable } from '../conversation/address.ts';
import type { ChatAddress, Selector } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import { record as fields } from '../json.ts';
import type { ChatRow } from '../list/rows.ts';
import { newKey } from './key.ts';
import { explain, refusalOf } from './refusals.ts';
import type { Refusal } from './refusals.ts';

// The rules and words below come from the CLI's terminal interface: apps/tui/src/tui-model.ts.

/** The emoji WhatsApp offers first, in the form phones send. */
export const quickEmoji = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;
/** How long the runtime waits for WhatsApp to accept a reaction before it answers. */
const reactionAckMs = 5000;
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

export type Mark = 'archive' | 'mark-read';

/** The reactions and marks of one account. Each is asked once, and nothing shows as done before the runtime says so. */
export class Doing {
  private readonly act: Act;
  private readonly account: string;
  private readonly listeners = new Set<() => void>();
  /** What each message is being reacted with, by its key; null removes. */
  private reactions: ReadonlyMap<string, string | null> = new Map();
  private readonly marking = new Set<string>();
  private said: { readonly text: string; readonly undo?: () => void } | null =
    null;
  private busy: string | null = null;
  private noRoom = false;
  private troubles: readonly string[] = [];

  constructor(act: Act, account: string) {
    this.act = act;
    this.account = account;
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

  readonly confirm = (text: string, undo?: () => void): void => {
    const word = undo ? { text, undo } : { text };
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
    /** Says a refusal in its own way, and then returns true. */
    said: (refusal: Refusal) => boolean = () => false,
  ): Promise<Record<string, unknown> | null> {
    try {
      return fields(await this.act(this.account, command)) ?? {};
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal && said(refusal)) return null;
      // The request is right, so a runtime that finds it wrong does not know it yet.
      const old =
        command.command === 'pin' && refusal?.code === 'INVALID_ARGUMENT';
      const why =
        refusal &&
        explain(
          refusal,
          old
            ? 'atualize o runtime desta conta.'
            : 'o runtime recusou o pedido.',
        );
      this.warn(why ? `Não deu para ${verb}: ${why}` : unconfirmed);
      return null;
    }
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
    reread: () => Promise<void>,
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
        waitAckMs: reactionAckMs,
      },
      verb,
      unconfirmed,
    );
    if (answer && answer.acceptance !== 'server-ack') this.warn(unconfirmed);
    // The accepted reaction and the end of the pending one show together.
    await reread();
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
        if (reason !== 'too-many-pinned') return false;
        this.noRoom = true;
        this.changed();
        return true;
      },
    );
    for (const item of jids) this.marking.delete(item);
    if (answer) {
      if (fields(answer.appStateResponse)?.status !== 'version-matched')
        this.warn(unconfirmed);
      else if (value) this.confirm('Conversa fixada');
      else
        this.confirm('Conversa desafixada', () => {
          // Once: the word goes with the click.
          this.said = null;
          this.changed();
          // The bridge knows whether there is a connection by then.
          void this.pin(chat, true, true, ended);
        });
    }
    ended();
  }

  /**
   * Archives a chat, marks it read, or the reverse, only if nothing arrived after what the
   * row showed when its menu opened.
   */
  async mark(
    chat: ChatRow,
    command: Mark,
    value: boolean,
    online: boolean,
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
    if (!answer) return;
    if (fields(answer.request)?.attempt !== 'sdk-returned')
      this.warn(unconfirmed);
    else if (fields(answer.feedback)?.latestIncomingChanged === true)
      this.warn(`Conversa ${named} ${done}, mas chegou mensagem nova depois.`);
    else this.confirm(`Conversa ${done}`);
  }
}

/** One for each account. */
export class Doings {
  private readonly accounts = new Map<string, Doing>();
  private readonly act: Act;

  constructor(act: Act) {
    this.act = act;
  }

  of(account: string): Doing {
    const known = this.accounts.get(account);
    if (known) return known;
    const doing = new Doing(this.act, account);
    this.accounts.set(account, doing);
    return doing;
  }
}
