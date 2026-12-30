/**
 * A new key for one action. The prefix makes it count as the owner's (agents/journal.ts),
 * and the bridge refuses any other.
 */
export const newKey = (): string => `whatscli-desktop-${crypto.randomUUID()}`;
