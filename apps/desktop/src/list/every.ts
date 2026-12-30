import type { Call, ReadCommand } from '../bridge.ts';
import { Pages } from './pages.ts';
import type { Pending } from './pending.ts';
import { Texts } from './sayings.ts';

/** A list with all the chats on screen, or the names of them. */
type Viewer = { wanted: () => boolean; changed: () => void };

/**
 * Every chat of one account, for a search or for the names of the starred messages. They stay in
 * memory for the next time, once for all the lists of the account. A chat can have another name
 * by then, and nothing on screen tells it, so the next time shows them at once and, when the
 * account changed since, reads all of them again.
 */
export class EveryChat {
  private pages: Pages | null = null;
  private readonly viewers = new Set<Viewer>();
  private readonly texts: Texts;
  private readonly pending: Pending;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    pending: Pending,
  ) {
    this.texts = new Texts(call);
    this.pending = pending;
  }

  open(viewer: Viewer): Pages {
    this.viewers.add(viewer);
    // The runtime can be another one by now.
    this.texts.textless = false;
    const pages = (this.pages ??= this.create());
    pages.again();
    pages.look(new Set(), Infinity);
    return pages;
  }

  close(viewer: Viewer): void {
    this.viewers.delete(viewer);
  }

  /** Something changed in the account. Without a viewer, it only remembers that. */
  touch(): void {
    this.pages?.touch();
  }

  /** The account is no longer in use here, and nothing of it stays. */
  drop(): void {
    this.pages = null;
  }

  private create(): Pages {
    const pages: Pages = new Pages(
      this.texts.page,
      {},
      () =>
        this.pages === pages &&
        [...this.viewers].some((viewer) => viewer.wanted()),
      () => {
        for (const viewer of this.viewers) viewer.changed();
      },
      undefined,
      this.pending,
    );
    return pages;
  }
}
