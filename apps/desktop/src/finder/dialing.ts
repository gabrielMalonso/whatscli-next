import type { Item } from '../list/items.ts';
import { samePhone, typedIn } from '../list/typed.ts';
import type { Typed } from '../list/typed.ts';

/** A number in the text, and an account that could talk to it. */
export type Dial = Typed & { key: string; account: string };

/**
 * The numbers of a text, each with the accounts that have no chat with it on the list: that chat
 * is the way there, and nobody has to be asked. WhatsApp is asked nothing here.
 */
export const dialsOf = (
  query: string,
  accounts: readonly string[],
  items: readonly Item[],
): Dial[] =>
  accounts.flatMap((account) =>
    typedIn(query, account).flatMap((typed) =>
      samePhone(typed.phone, account) ||
      items.some(
        (item) =>
          item.type === 'chat' &&
          (accounts.length === 1 || item.account === account) &&
          item.chat.phone !== null &&
          samePhone(item.chat.phone, typed.phone),
      )
        ? []
        : [{ ...typed, account, key: `dial:${account}:${typed.phone}` }],
    ),
  );
