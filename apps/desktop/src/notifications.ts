import { setOpenChat } from './bridge.ts';
import { isOn } from './accounts.ts';
import type { Accounts } from './accounts.ts';
import type { Lists } from './list/lists.ts';
import { Listeners } from './listeners.ts';

/** Chosen in place of an account, for the list of all of them. */
export const everyAccount = 'all';

export type Choice = {
  /** Null until one is chosen: then the first is on screen. */
  account: string | null;
  /** One more for each chat asked for from outside the list, as by a notification. */
  clicks: number;
  /** The chat was asked for so, and shows in place of the list. No account was chosen since. */
  clicked: boolean;
  /** The settings are over it, and it waits as it was. */
  settings: boolean;
  /** The section that a click in the conversation asked for: its answer leads back there. */
  section: string | null;
  /** The page of the agents is over it, or its chat was opened from there and leads back. */
  agents: 'page' | 'chat' | null;
};

/** Which account is on screen: the one chosen there, or that of a clicked notification. */
export class Choices extends Listeners {
  private choice: Choice = {
    account: null,
    clicks: 0,
    clicked: false,
    settings: false,
    section: null,
    agents: null,
  };
  private readonly accounts: Pick<Accounts, 'snapshot'>;
  private readonly lists: Pick<Lists, 'of' | 'all'>;

  constructor(
    accounts: Pick<Accounts, 'snapshot'>,
    lists: Pick<Lists, 'of' | 'all'>,
  ) {
    super();
    this.accounts = accounts;
    this.lists = lists;
  }

  readonly snapshot = (): Choice => this.choice;

  private set(choice: Partial<Choice>): void {
    this.choice = { ...this.choice, ...choice };
    this.tell();
  }

  readonly choose = (account: string): void =>
    this.set({ account, clicked: false, settings: false, agents: null });

  /** The account that is on screen without being chosen stays there. Nothing else changes. */
  readonly stay = (account: string): void => {
    if (this.choice.account !== account) this.set({ account });
  };

  readonly showSettings = (
    settings: boolean,
    section: string | null = null,
  ): void => this.set({ settings, section });

  /** A chat of any account that is on. A notification can be older than the accounts file. The list of all stays on screen. */
  readonly open = (account: string, jid: string, title?: string): void =>
    this.goTo(null, account, jid, null, title);

  /** One message of a chat of any account, as a click on the audio that plays asks for. */
  readonly openAt = (account: string, jid: string, messageId: string): void =>
    this.goTo(null, account, jid, messageId);

  readonly showAgents = (shown: boolean): void =>
    this.set({ agents: shown ? 'page' : null, settings: false });

  /** A chat, or one message of it, that leads back to the page of the agents. */
  readonly openFromAgents = (
    ...chat: [
      account: string,
      jid: string,
      messageId: string | null,
      title: string,
    ]
  ): void => this.goTo('chat', ...chat);

  private goTo(
    agents: Choice['agents'],
    account: string,
    jid: string,
    messageId: string | null,
    title?: string,
  ): void {
    const accounts = this.accounts
      .snapshot()
      .filter(isOn)
      .map((view) => view.account);
    if (!accounts.includes(account)) return;
    const all = this.choice.account === everyAccount;
    if (all) this.lists.all(accounts).openChat(account, jid, messageId, title);
    else this.lists.of(account).openChat(jid, messageId, title);
    this.set({
      account: all ? everyAccount : account,
      clicks: this.choice.clicks + 1,
      clicked: true,
      settings: false,
      agents,
    });
  }
}

type OpenChat = [account: string, jid: string] | null;

/**
 * Tells which chat is on screen, once per change: leaving one and entering another happen
 * together, and only the last counts.
 */
export function watcher(
  tell: (open: OpenChat) => void,
): (account: string, jid: string) => () => void {
  let open: OpenChat = null;
  let waiting = false;
  const set = (next: OpenChat) => {
    open = next;
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      tell(open);
    });
  };
  return (account, jid) => {
    const own: OpenChat = [account, jid];
    set(own);
    return () => {
      if (open === own) set(null);
    };
  };
}

/** The chat is on screen until the returned function runs. */
export const watch = watcher((open) => void setOpenChat(open));
