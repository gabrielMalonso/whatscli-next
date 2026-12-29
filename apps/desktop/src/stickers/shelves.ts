import { useEffect, useState } from 'react';
import { call, onChanged } from '../bridge.ts';
import { record } from '../json.ts';
import { joined, mayGrow, most, shelfNames, shelfOf } from './shelf.ts';
import type { Shelf, ShelfName } from './shelf.ts';

/** `again` is whether asking again can bring it. */
type Trouble = { trouble: string; again: boolean };
export type Shown = Shelf | Trouble;
export const isTrouble = (shown: Shown): shown is Trouble => 'trouble' in shown;

let last: ShelfName | null = null;
/** The list that the person last went to, while the app is open. */
export const lastShelf = (): ShelfName | null => last;
export const keepShelf = (name: ShelfName): void => {
  last = name;
};

const troubleOf = (error: unknown): Trouble =>
  record(error)?.code === 'INVALID_ARGUMENT'
    ? {
        trouble: 'Atualize o runtime desta conta para usar figurinhas',
        again: false,
      }
    : { trouble: 'Não deu para ler as figurinhas', again: true };

/**
 * Both lists of an account, asked when the panel opens, and null until each one comes. While the
 * favorites are not whole, each change of the account asks for them again.
 */
export function useShelves(account: string) {
  const [shelves, setShelves] = useState<Record<ShelfName, Shown | null>>({
    favorites: null,
    recent: null,
  });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let open = true;
    const asking = new Set<ShelfName>();
    /** It changed while the answer was on its way. */
    const again = new Set<ShelfName>();
    const known: Partial<Record<ShelfName, Shelf>> = {};
    const ask = async (list: ShelfName): Promise<void> => {
      if (asking.has(list)) return void again.add(list);
      asking.add(list);
      let shown: Shown;
      try {
        const answer = await call(account, {
          command: 'stickers',
          list,
          limit: most,
        });
        const now = shelfOf(answer);
        shown = now
          ? (known[list] = joined(known[list] ?? null, now))
          : troubleOf(null);
      } catch (error) {
        // What is on screen stays there.
        shown = known[list] ?? troubleOf(error);
      }
      asking.delete(list);
      if (!open) return;
      setShelves((before) => ({ ...before, [list]: shown }));
      if (again.delete(list) && known[list] && mayGrow(known[list]))
        void ask(list);
    };
    for (const list of shelfNames) void ask(list);
    const stop = onChanged(account, () => {
      const { favorites } = known;
      if (asking.has('favorites') || (favorites && mayGrow(favorites)))
        void ask('favorites');
    });
    return () => {
      open = false;
      stop();
    };
  }, [account, turn]);
  return {
    shelves,
    retry: () => {
      setShelves({ favorites: null, recent: null });
      setTurn((turn) => turn + 1);
    },
  };
}
