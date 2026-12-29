import type { Call, ReadCommand } from '../bridge.ts';
import { record } from '../json.ts';
import { reason } from './pages.ts';
import { withPage } from './results.ts';
import type { Found } from './results.ts';

/** As many as the runtime gives at once. */
const pageSize = 100;

/**
 * The starred messages of an account, the newest first. They are read in pages as the screen
 * needs them. After a change, all that were read are read again, and what is on screen stays
 * until then, so nobody loses their place.
 */
export class Stars {
  rows: readonly Found[] = [];
  /** All were read, so an empty list is really empty. */
  complete = false;
  failed: string | null = null;
  private offset = 0;
  /** What was asked for and not read yet: all again, or one more page. */
  private stale = true;
  private wantsMore = false;
  private outdated = false;
  private reading = false;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  /** Whether anyone still looks at them. */
  private readonly wanted: () => boolean;
  private readonly changed: () => void;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    wanted: () => boolean,
    changed: () => void,
  ) {
    this.call = call;
    this.wanted = wanted;
    this.changed = changed;
  }

  /** Something changed in the account. */
  touch(): void {
    // A runtime without the command does not get it with a change.
    if (this.outdated) return;
    this.stale = true;
    void this.read();
  }

  more(): void {
    // The screen asks again with each answer.
    if (this.complete || this.reading || this.failed !== null) return;
    this.wantsMore = true;
    void this.read();
  }

  retry(): void {
    if (this.failed === null) return;
    this.failed = null;
    this.outdated = false;
    void this.read();
  }

  private async read(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    while (this.wanted() && (this.stale || this.wantsMore)) {
      const again = this.stale;
      this.stale = this.wantsMore = false;
      try {
        await this.readTo(again);
      } catch (error) {
        // What changed meanwhile is asked for anyway.
        if (!this.stale) {
          this.failed = this.explain(error);
          this.stale = again;
          this.wantsMore = !again;
          break;
        }
      }
      if (this.wanted()) this.changed();
    }
    this.reading = false;
    if (this.wanted()) this.changed();
  }

  /** The next page, or all that were read, which show together. */
  private async readTo(again: boolean): Promise<void> {
    let offset = again ? 0 : this.offset;
    let rows = again ? [] : this.rows;
    for (;;) {
      const data = await this.call({
        command: 'starred',
        limit: pageSize,
        offset,
      });
      const page = withPage(rows, data, '');
      rows = page.rows;
      offset += page.size;
      const complete = page.size < pageSize;
      if (!complete && offset < this.offset && this.wanted()) continue;
      Object.assign(this, { rows, offset, complete });
      this.failed = null;
      return;
    }
  }

  private explain(error: unknown): string {
    this.outdated = record(error)?.code === 'INVALID_ARGUMENT';
    return this.outdated ? 'Atualize o runtime desta conta.' : reason(error);
  }
}
