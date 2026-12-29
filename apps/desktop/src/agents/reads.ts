type Known<T> = { value: T | undefined; turn: number; reading: boolean };

/** Reads at once. The bridge runs four calls per account, and a conversation needs its own. */
const lanes = 2;

/** Answers by key, read a few at a time, and only what was asked for last. */
export class Reads<T> {
  private readonly known = new Map<string, Known<T>>();
  private wanted: readonly string[] = [];
  private running = 0;
  /** One more for each change of the account. */
  private turn = 0;
  private readonly read: (key: string) => Promise<T>;
  /** Whether a change of the account can have changed this answer. */
  private readonly passes: (value: T, key: string) => boolean;
  private readonly changed: (key: string) => void;

  constructor(
    read: (key: string) => Promise<T>,
    passes: (value: T, key: string) => boolean,
    changed: (key: string) => void,
  ) {
    this.read = read;
    this.passes = passes;
    this.changed = changed;
  }

  get(key: string): T | undefined {
    return this.known.get(key)?.value;
  }

  /** Whether an answer can still come: it was not read yet, and did not fail. */
  asks(key: string): boolean {
    const known = this.known.get(key);
    return !known || known.reading;
  }

  change(): void {
    this.turn++;
  }

  /** Lets go of all the others. */
  keep(keys: ReadonlySet<string>): void {
    this.wanted = this.wanted.filter((key) => keys.has(key));
    for (const key of this.known.keys())
      if (!keys.has(key)) this.known.delete(key);
  }

  private needs(key: string): boolean {
    const known = this.known.get(key);
    if (!known) return true;
    if (known.reading || known.turn === this.turn) return false;
    // One that failed is tried again.
    return known.value === undefined || this.passes(known.value, key);
  }

  /** Reads these, in this order. They take the place of what still waited. */
  want(keys: readonly string[]): void {
    this.wanted = keys.filter((key) => this.needs(key));
    while (this.running < lanes && this.wanted.length) {
      const [key, ...rest] = this.wanted as [string, ...string[]];
      this.wanted = rest;
      this.running++;
      void this.readOne(key).finally(() => {
        this.running--;
        this.want(this.wanted);
      });
    }
  }

  private async readOne(key: string): Promise<void> {
    const next: Known<T> = {
      value: this.known.get(key)?.value,
      turn: this.turn,
      reading: true,
    };
    this.known.set(key, next);
    try {
      next.value = await this.read(key);
    } catch {
      // What was known stays, until the next change of the account.
    }
    next.reading = false;
    if (this.known.get(key) === next) this.changed(key);
  }
}
