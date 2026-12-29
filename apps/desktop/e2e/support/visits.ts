type Command = Record<string, unknown> & { command: string };
type Visit = {
  account: string;
  jid: unknown;
  /** The newest messages that need no mark any more: read here, or marked unread since. */
  over: Set<unknown>;
  left: number;
};

/**
 * The address that tells a person apart. The first one of each account has two, which the runtime
 * joins: a chat opened by the number is marked by the LID.
 */
function personOf(account: string, jid: unknown): unknown {
  const base = account.slice(-3);
  // Who got a first message has the chat under a LID with the number in it.
  const [, met] = /^9000(1202555\d{4})@lid$/.exec(String(jid)) ?? [];
  if (met) return `${met}@s.whatsapp.net`;
  return jid === `9000${base}002@lid`
    ? `12025550${Number(base) + 1}@s.whatsapp.net`
    : jid;
}

/** A mark that was on its way as the person went on to another chat. */
const lateMs = 1000;

/**
 * Tells the marks that the app makes by itself, because a person sees a chat, from every other
 * one. It knows the chat on screen by its pinned messages, which only an open conversation reads.
 * A mark of another chat or account, or a second one for the same message, is not explained: it
 * counts as an action, which a scenario has to announce.
 */
export class Visits {
  /** The one on screen, in any account, and the one before it. */
  private visits: readonly Visit[] = [];
  private readonly read = new Set<string>();

  /** Hears every command, in order. Returns whether it is such a mark. */
  explain(account: string, command: Command): boolean {
    const { ifLatestIncoming: newest } = command;
    const jid = personOf(account, command.jid);
    const [last] = this.visits;
    if (command.command === 'pinned-messages') {
      if (last?.account === account && last.jid === jid) return false;
      const visit = { account, jid, over: new Set(), left: Infinity };
      this.visits = [
        visit,
        ...(last ? [{ ...last, left: Date.now() + lateMs }] : []),
      ];
      return false;
    }
    if (command.command !== 'mark-read') return false;
    const visit = this.visits.find(
      (one) =>
        one.account === account && one.jid === jid && one.left > Date.now(),
    );
    const key = [account, jid, newest].join(' ');
    const explained =
      command.value === true &&
      !!visit &&
      !visit.over.has(newest) &&
      !this.read.has(key);
    visit?.over.add(newest);
    if (command.value === true) this.read.add(key);
    else this.read.delete(key);
    return explained;
  }
}
