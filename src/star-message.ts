import { chatModificationToAppPatch } from 'baileys';
import type { WAPatchCreate } from 'baileys';
import { authoredIndex, bubble, requireAuthor } from './delete-message.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
import type { Store } from './store.js';

/** Select one stored message to star or unstar. */
export function starTarget(
  store: Store,
  named: string,
  ref: MessageSelector,
): ReactionTarget {
  const { target } = bubble(store, named, ref, 'not-starrable');
  requireAuthor(named, target);
  return target;
}

/** The app-state record of a star, in the form seen in WhatsApp Web. */
export function starPatch(
  target: ReactionTarget,
  jid: string,
  star: boolean,
): WAPatchCreate {
  const { id, fromMe } = target;
  // The collection of WhatsApp Web; the SDK would write it in `regular_low`.
  const patch = authoredIndex(
    chatModificationToAppPatch(
      { star: { messages: [{ id, fromMe }], star } },
      jid,
    ),
    target,
  );
  return { ...patch, type: 'regular_high' };
}
