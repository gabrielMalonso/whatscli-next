import type { ChatRow } from './rows.ts';
import { plainSearch } from './text.ts';

/** The chats with this in their name or number, without regard to accents. */
export function matching<Row extends Pick<ChatRow, 'title' | 'phone'>>(
  rows: readonly Row[],
  text: string,
): Row[] {
  const query = plainSearch(text);
  const digits = query.replace(/\D/g, '');
  const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
  return rows.filter(
    ({ title, phone }) =>
      plainSearch(title).includes(query) ||
      (number && !!digits && !!phone?.replace(/\D/g, '').includes(digits)),
  );
}
