import { useEffect, useState } from 'react';
import { call, onChanged } from '../bridge.ts';
import { record } from '../json.ts';
import type { Favoring, Wishes } from './favoring.ts';
import { arranged, joined, most, shelfNames, shelfOf } from './shelf.ts';
import type { Shelf, ShelfName, Sticker } from './shelf.ts';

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
        trouble: 'Esta conta precisa ser atualizada para usar figurinhas',
        again: false,
      }
    : { trouble: 'Não deu para ler as figurinhas', again: true };

type Shelves = Record<ShelfName, Shown | null> & {
  /** The favorites in their places on screen, also those that are no longer favorites. */
  placed: readonly Sticker[];
};
const nothing: Shelves = { favorites: null, recent: null, placed: [] };

const stickersOf = (shown: Shown | null): readonly Sticker[] =>
  shown && !isTrouble(shown) ? shown.stickers : [];

/** Each favorite in its place. */
const placedIn = (
  { favorites, recent, placed }: Shelves,
  wishes: Wishes,
): readonly Sticker[] =>
  favorites && !isTrouble(favorites)
    ? arranged(favorites, wishes, stickersOf(recent))
    : placed;

/**
 * Both lists of an account, asked when the panel opens, and null until each one comes. Each change
 * of the account asks for the favorites again.
 */
export function useShelves(account: string, favoring: Favoring) {
  const [shelves, setShelves] = useState(nothing);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let open = true;
    const known: Partial<Record<ShelfName, Shelf>> = {};
    const read = async (list: ShelfName): Promise<void> => {
      let shown: Shown;
      try {
        const now = shelfOf(
          await call(account, { command: 'stickers', list, limit: most }),
        );
        if (now) known[list] = now;
        shown = known[list] ?? troubleOf(null);
      } catch (error) {
        // What is on screen stays there.
        shown = known[list] ?? troubleOf(error);
      }
      if (!open) return;
      // Nothing moves under the mouse, nor under the keyboard.
      const stays = document.querySelector(
        '.stickers .grid:is(:hover, :focus-within)',
      );
      setShelves((before) => {
        const now = { ...before, [list]: shown };
        const all = placedIn(now, favoring.snapshot());
        return { ...now, placed: stays ? joined(before.placed, all) : all };
      });
    };
    const reading: Partial<Record<ShelfName, Promise<void>>> = {};
    const stale = new Set<ShelfName>();
    /** Ends once the list was read as it is from now on. */
    const ask = (list: ShelfName): Promise<void> => {
      stale.add(list);
      reading[list] ??= (async () => {
        while (stale.delete(list)) await read(list);
        delete reading[list];
      })();
      return reading[list];
    };
    for (const list of shelfNames) void ask(list);
    const leave = [
      favoring.watch(async (_, value) => {
        // The runtime lists one only once it has its file, a moment after WhatsApp took it.
        for (let turn = 0; open && turn < 9; turn++) {
          await ask('favorites');
          if (!value || !known.favorites?.coming) return;
          await new Promise((over) => setTimeout(over, 99));
        }
      }),
      onChanged(account, () => {
        if (reading.favorites || known.favorites) void ask('favorites');
      }),
    ];
    return () => {
      open = false;
      for (const stop of leave) stop();
    };
  }, [account, favoring, turn]);
  return {
    shelves,
    /** The favorites come on screen: each one goes to its place. */
    settle: () =>
      setShelves((before) => ({
        ...before,
        placed: placedIn(before, favoring.snapshot()),
      })),
    retry: () => {
      setShelves(nothing);
      setTurn((turn) => turn + 1);
    },
  };
}
