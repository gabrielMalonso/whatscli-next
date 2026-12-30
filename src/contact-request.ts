import { contactName } from './contact-card.js';
import { CommandError } from './errors.js';
import { isPn } from './identity.js';
import { boolean, record, string } from './request-fields.js';
import type { ContactChange, ContactSeen } from './saved-contacts.js';

/** A contact is changed by the number: neither a name nor a LID says which record it is. */
export function numberJid(value: Record<string, unknown>): string {
  const jid = string(value.jid, 'jid');
  if (!isPn(jid))
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${String(value.command)} requires the exact JID of a number`,
    );
  return jid;
}

const lastNameOf = (value: unknown): string =>
  value === '' ? '' : contactName(string(value, 'lastName'));
const onPhoneOf = (value: unknown): boolean | null =>
  value === null ? null : boolean(value, 'onPhone');

export function contactChange(
  value: Record<string, unknown>,
): { command: 'save-contact'; key: string } & ContactChange {
  const was = record(value.was) ?? {};
  // As `saved-contact` said it, also when a client would not write it so.
  const seen: ContactSeen = boolean(was.saved, 'was.saved')
    ? {
        saved: true,
        firstName: String(was.firstName),
        lastName: String(was.lastName),
        onPhone: onPhoneOf(was.onPhone),
      }
    : { saved: false };
  const onPhone = onPhoneOf(value.onPhone);
  if (onPhone === null && !(seen.saved && seen.onPhone === null))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'onPhone must be a boolean, or null for a contact that did not say it',
    );
  return {
    command: 'save-contact',
    jid: numberJid(value),
    key: string(value.key, 'key'),
    firstName: contactName(string(value.firstName, 'firstName')).trim(),
    lastName: lastNameOf(value.lastName).trim(),
    onPhone,
    was: seen,
  };
}
