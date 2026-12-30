import { CommandError } from './errors.js';
import { contactJid } from './identity.js';
import { record, string } from './request-fields.js';

/** Who a text mentions. */
export type Mentioned = {
  /** By the JIDs of the group. */
  mentions?: string[];
  /** Everyone in the group, whom the text names as `@all`. */
  mentionsEveryone?: true;
};

/** Only this part of a request, or of what is recorded of it. */
export const mentionedIn = ({
  mentions,
  mentionsEveryone,
}: Mentioned): Mentioned => ({
  ...(mentions ? { mentions } : {}),
  ...(mentionsEveryone ? { mentionsEveryone } : {}),
});

/** As WhatsApp writes a mention: `@` and the part of the JID before its `@`. */
export const isWritten = (jid: string, text: string): boolean =>
  new RegExp(`@${jid.slice(0, jid.indexOf('@'))}(?!\\d)`).test(text);

const fields = new Set(['text', 'mentions', 'mentionsEveryone']);
const invalid = (message: string) =>
  new CommandError('INVALID_ARGUMENT', message);

/**
 * A text that mentions people comes as `{text, mentions, mentionsEveryone}` in place of a string,
 * with one of the last two or both. A runtime that does not know one of them refuses that, where
 * it would ignore a field beside the text and send it with bare digits. Undefined for a plain text.
 */
export function mentioning(
  value: unknown,
  label: string,
  jid: string,
): ({ text: string } & Mentioned) | undefined {
  const given = record(value);
  if (!given) return undefined;
  if (Object.keys(given).some((key) => !fields.has(key)))
    throw invalid(`${label} has an unknown field`);
  const text = string(given.text, `${label}.text`);
  const everyone = given.mentionsEveryone;
  if (everyone !== undefined && everyone !== true)
    throw invalid(`${label}.mentionsEveryone can only be true`);
  const isNamed = !everyone || given.mentions !== undefined;
  if (isNamed && (!Array.isArray(given.mentions) || !given.mentions.length))
    throw invalid(`${label}.mentions must be a nonempty list of JIDs`);
  if (!jid.endsWith('@g.us'))
    throw invalid('Only a message to a group can mention someone');
  // As WhatsApp Web looks for it.
  if (everyone && !/@all\b/.test(text))
    throw invalid(`${label} must have @all to mention everyone`);
  const mentions = ((given.mentions ?? []) as unknown[]).map((one) =>
    contactJid(string(one, `${label}.mentions`)),
  );
  // A phone number and a LID with the same digits would be one `@` for two people.
  if (new Set(mentions.map((one) => one.split('@')[0])).size < mentions.length)
    throw invalid(`${label}.mentions names the same digits twice`);
  if (!mentions.every((one) => isWritten(one, text)))
    throw invalid(
      `Each of ${label}.mentions must be in the text as @ and the digits of its JID`,
    );
  return {
    text,
    ...(mentions.length ? { mentions } : {}),
    ...(everyone ? { mentionsEveryone: true } : {}),
  };
}
