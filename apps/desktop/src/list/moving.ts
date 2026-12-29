import type { ListModel } from './model.ts';

type Place = Pick<ListModel, 'items' | 'cursor' | 'opened' | 'searchText'>;

/** Where the arrows are in a list, else its open chat. */
export function activeIn({ items, cursor, opened, searchText }: Place): number {
  // A row's own address can change to the person's other one.
  const at = (...keys: string[]) =>
    items.findIndex((item) =>
      item.type === 'chat'
        ? item.chat.jids.some((jid) =>
            keys.includes(chatKey(jid, item.account)),
          )
        : keys.includes(item.key),
    );
  const index = cursor === null ? -1 : at(cursor);
  if (index >= 0 || !opened || searchText) return index;
  return at(...opened.jids.map((jid) => chatKey(jid, opened.account)));
}

/** Where that many chats and results from there is, or -1 without any. */
export function moved(list: Place, steps: number): number {
  const real = list.items.flatMap((item, index) =>
    item.type === 'chat' || item.type === 'found' ? [index] : [],
  );
  const from = real.indexOf(activeIn(list));
  // The first arrow only shows where the keyboard is.
  const to = from < 0 && Number.isFinite(steps) ? 0 : from + steps;
  return real[Math.max(0, Math.min(to, real.length - 1))] ?? -1;
}

export const chatKey = (jid: string, account = ''): string =>
  `chat:${account}${account && ':'}${jid}`;
