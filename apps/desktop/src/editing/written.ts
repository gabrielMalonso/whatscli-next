import { oneLine } from '../list/text.ts';

const literal = (text: string): string =>
  text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * A stored text as a person writes it, with a name for who it mentions, and the way back to the
 * numbers the message carries. A name that could be two people, or that the text already has,
 * stays a number.
 */
export function written(
  text: string,
  mentions: readonly string[],
  name: (jid: string) => string,
): { text: string; back: (text: string) => string } {
  const users = new Map<string, string | null>();
  for (const jid of mentions) {
    const user = /^(\d+)@/.exec(jid)?.[1];
    if (!user) continue;
    const said = `@${oneLine(name(jid))}`;
    const other = users.get(user);
    users.set(user, other === undefined || other === said ? said : null);
  }
  const names = [...users.values()];
  const numbers = new Map<string, string>();
  for (const [user, said] of users)
    if (
      said !== null &&
      said !== '@' &&
      !text.includes(said) &&
      names.filter((other) => other === said).length === 1
    )
      numbers.set(said, `@${user}`);
  // The longest first: "Ana Maria" is not "Ana".
  const found = [...numbers.keys()].sort((a, b) => b.length - a.length);
  const anyName = new RegExp(
    `(?:${found.map(literal).join('|')})(?![\\p{L}\\p{N}])`,
    'gu',
  );
  return {
    text: text.replace(/@(\d+)/g, (number, user: string) => {
      const said = users.get(user);
      return said && numbers.has(said) ? said : number;
    }),
    back: (text) =>
      found.length ? text.replace(anyName, (said) => numbers.get(said)!) : text,
  };
}
