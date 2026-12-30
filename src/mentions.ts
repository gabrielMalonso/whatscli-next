import { CommandError } from './errors.js';
import { contactJid } from './identity.js';
import { record, string } from './request-fields.js';

/** As WhatsApp writes a mention: `@` and the part of the JID before its `@`. */
export const isWritten = (jid: string, text: string): boolean =>
  new RegExp(`@${jid.slice(0, jid.indexOf('@'))}(?!\\d)`).test(text);

const invalid = (message: string) =>
  new CommandError('INVALID_ARGUMENT', message);

/**
 * A text that mentions people comes as `{text, mentions}` in place of a string. A runtime that
 * does not know mentions refuses that, where it would ignore a field beside the text and send it
 * with bare digits. Undefined for a plain text.
 */
export function mentioning(
  value: unknown,
  label: string,
  jid: string,
): { text: string; mentions: string[] } | undefined {
  const given = record(value);
  if (!given) return undefined;
  if (Object.keys(given).some((key) => key !== 'text' && key !== 'mentions'))
    throw invalid(`${label} has an unknown field`);
  const text = string(given.text, `${label}.text`);
  if (!Array.isArray(given.mentions) || !given.mentions.length)
    throw invalid(`${label}.mentions must be a nonempty list of JIDs`);
  if (!jid.endsWith('@g.us'))
    throw invalid('Only a message to a group can mention someone');
  const mentions = given.mentions.map((one) =>
    contactJid(string(one, `${label}.mentions`)),
  );
  // A phone number and a LID with the same digits would be one `@` for two people.
  if (new Set(mentions.map((one) => one.split('@')[0])).size < mentions.length)
    throw invalid(`${label}.mentions names the same digits twice`);
  if (!mentions.every((one) => isWritten(one, text)))
    throw invalid(
      `Each of ${label}.mentions must be in the text as @ and the digits of its JID`,
    );
  return { text, mentions };
}
