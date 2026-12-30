import type { ChatRow } from './rows.ts';
import { plainSearch } from './text.ts';
import { samePhone, typedIn } from './typed.ts';

/**
 * The chats with this in their name or number, without regard to accents. A whole number is found
 * as it is written, also among other words and without its ninth digit.
 */
export function matching<Row extends Pick<ChatRow, 'title' | 'phone'>>(
  rows: readonly Row[],
  text: string,
): Row[] {
  const query = plainSearch(text);
  const digits = query.replace(/\D/g, '');
  const number = /^[\d\s+().-]+$/.test(query) || digits.length > 3;
  const typed = typedIn(text, '');
  return rows.filter(
    ({ title, phone }) =>
      plainSearch(title).includes(query) ||
      (number && !!digits && !!phone?.replace(/\D/g, '').includes(digits)) ||
      (!!phone && typed.some((one) => samePhone(one.phone, phone))),
  );
}
