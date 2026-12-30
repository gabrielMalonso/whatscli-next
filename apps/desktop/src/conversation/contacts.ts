import { record as fields } from '../json.ts';
import { list, text as string } from '../list/rows.ts';
import { formatPhone, oneLine } from '../list/text.ts';

/** A contact that someone shared. The name and the numbers are their word, and prove no identity. */
export type SharedContact = {
  name: string | null;
  /** As they were written. */
  phones: readonly string[];
};

/** The contacts of a row, in their order. */
export const contactsOf = (row: Record<string, unknown>): SharedContact[] =>
  list(fields(row.contacts)?.cards).flatMap((value) => {
    const card = fields(value);
    const name =
      oneLine(string(card?.displayName) ?? '') ||
      oneLine(string(card?.name) ?? '') ||
      null;
    const phones = list(card?.phones).flatMap((phone) => {
      const written = oneLine(string(phone) ?? '');
      return written ? formatPhone(written) : [];
    });
    // One number can be there twice, written in two ways.
    return name || phones.length
      ? [{ name, phones: [...new Set(phones)] }]
      : [];
  });

/**
 * The address of a number written with its country, to look for a picture that this account
 * already may see. Nothing is ever sent to it: that takes a number that WhatsApp confirmed.
 */
export function pictured(phone: string | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  // After a ";" comes an extension, which is no part of the number.
  return /^\+[^;]+$/.test(phone ?? '') && /^[1-9]\d{7,14}$/.test(digits)
    ? `${digits}@s.whatsapp.net`
    : '';
}

/** Who they are, in one line, or nothing when there is nobody. */
export function namesOf(contacts: readonly SharedContact[]): string {
  const [first, ...others] = contacts;
  const name = first?.name ?? first?.phones[0];
  if (!name) return '';
  return others.length ? `${name} e mais ${others.length}` : name;
}
