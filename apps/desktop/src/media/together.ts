import { kindOf } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { inPlace } from './look.ts';

/** The longest between two that came together, in seconds. */
const most = 10 * 60;

const isFile = (message: Message): boolean => {
  const kind = inPlace(message);
  return kind === 'photo' || kind === 'video' || kind === 'document';
};

/** What stands between two of them for nobody: a notice, or what is not drawn. */
const isNobodys = (message: Message): boolean =>
  ['hidden', 'system'].includes(kindOf(message));

/**
 * The photos, videos and documents that came with this one, oldest first: from the same person,
 * each soon after the one before. A text or an audio of that person does not part them, and a
 * message of another person does. `messages` are those loaded, newest first. Empty for any other.
 */
export function togetherWith(
  message: Message,
  messages: readonly Message[],
): readonly Message[] {
  const at = messages.findIndex(({ key }) => key === message.key);
  if (at < 0 || !isFile(message)) return [];
  const reach = (step: 1 | -1) => {
    const found: Message[] = [];
    let last = message;
    for (let next = at + step; messages[next]; next += step) {
      const one = messages[next]!;
      if (isNobodys(one)) continue;
      const isSame =
        one.fromMe === message.fromMe &&
        (one.fromMe || one.participant === message.participant);
      if (!isSame) break;
      if (!isFile(one)) continue;
      if (one.timestamp === null || last.timestamp === null) break;
      if (Math.abs(one.timestamp - last.timestamp) > most) break;
      found.push(one);
      last = one;
    }
    return found;
  };
  return [...reach(1).toReversed(), message, ...reach(-1)];
}
