import type { Call, ReadCommand } from '../bridge.ts';
import { record } from '../json.ts';
import { withPage } from './results.ts';
import type { Found } from './results.ts';
import { reasonOf } from './rows.ts';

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
  /** The page that runs is a new one, so the screen asks again when it sees it. */
  private paging = false;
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
    if (this.complete || this.paging || this.failed !== null) return;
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
      const more = this.wantsMore;
      this.stale = this.wantsMore = false;
      this.paging = !again || !this.offset;
      try {
        await this.readTo(again, more);
      } catch (error) {
        // What changed meanwhile is asked for anyway.
        if (!this.stale) {
          this.failed = this.explain(error);
          this.stale = again;
          this.wantsMore = more;
          break;
        }
      }
      if (this.wanted()) this.changed();
    }
    this.reading = this.paging = false;
    if (this.wanted()) this.changed();
  }

  /** The next page, or all that were read, and one more if asked for, which show together. */
  private async readTo(again: boolean, more: boolean): Promise<void> {
    let offset = again ? 0 : this.offset;
    let rows = again ? [] : this.rows;
    // All were read before: go to the end, which only a page that is not full shows.
    const end = this.complete ? Infinity : this.offset + (more ? 1 : 0);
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
      if (!complete && offset < end && this.wanted()) continue;
      Object.assign(this, { rows, offset, complete });
      this.failed = null;
      return;
    }
  }

  private explain(error: unknown): string {
    this.outdated = record(error)?.code === 'INVALID_ARGUMENT';
    return this.outdated
      ? 'Esta conta precisa ser atualizada.'
      : reasonOf(error);
  }
}
