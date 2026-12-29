export type Visit = { account: string; jid: string; title: string };

const same = (one: Visit, other: Visit): boolean =>
  one.account === other.account && one.jid === other.jid;

/** The last two chats seen, of any account, for going back to the one before. */
export class Visits {
  /** The newest first. */
  private last: readonly Visit[] = [];
  private shown: Visit | null = null;

  /** This chat is on screen until the returned function runs. */
  enter(visit: Visit): () => void {
    this.shown = visit;
    this.last = [
      visit,
      ...this.last.filter((other) => !same(visit, other)).slice(0, 1),
    ];
    return () => {
      if (this.shown === visit) this.shown = null;
    };
  }

  /** The one before the chat on screen. Without a chat there, the last one seen. */
  get before(): Visit | null {
    const { last, shown } = this;
    return last.find((visit) => !shown || !same(visit, shown)) ?? null;
  }
}
