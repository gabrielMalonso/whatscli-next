import type { Accounts } from '../accounts.ts';
import { Closing } from '../closing.ts';

type Keep = (accounts: string[]) => Promise<void>;

/**
 * The order of the accounts, by their numbers. A new one shows at once, and the Rust side keeps it
 * in the accounts file: what cannot be kept goes back, and the window says so for a moment.
 */
export class Order {
  readonly failed = new Closing();
  private readonly accounts: Pick<Accounts, 'snapshot' | 'arrange'>;
  private readonly keep: Keep;
  /** As the file has it. One that was added since is after them. */
  private kept: string[] | null = null;
  private wanted: string[] = [];
  private work: Promise<void> = Promise.resolve();

  constructor(accounts: Pick<Accounts, 'snapshot' | 'arrange'>, keep: Keep) {
    this.accounts = accounts;
    this.keep = keep;
  }

  readonly set = (wanted: string[]): Promise<void> => {
    this.kept ??= this.accounts.snapshot().map(({ account }) => account);
    this.wanted = wanted;
    this.accounts.arrange(wanted);
    // One at a time, and only the last of those that came meanwhile, as with a key held down.
    this.work = this.work.then(async () => {
      if (this.wanted !== wanted) return;
      try {
        await this.keep(wanted);
        this.kept = wanted;
      } catch {
        if (this.wanted !== wanted) return;
        this.accounts.arrange(this.kept!);
        this.failed.show();
      }
    });
    return this.work;
  };
}
