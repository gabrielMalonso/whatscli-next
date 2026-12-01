import { DEF_CALLBACK_PREFIX, DEF_TAG_PREFIX } from 'baileys';
import type { BinaryNode } from 'baileys';
import { protocolTag, protocolValue } from './frame-census.js';

/**
 * Signals that WhatsApp changed something the pinned SDK does not handle. They are
 * always on, carry only protocol terms and counters, and never change connection handling.
 */

/** How long an open connection may wait for the end of offline delivery before it is reported. */
export const OFFLINE_SYNC_STALL_MS = 120_000;

type Listeners = { eventNames(): (string | symbol)[] };

/**
 * Whether any root listener is registered for a stanza tag. This is a root-tag observation,
 * narrower than rc14's full dispatch: a listener scoped to other attributes or another first
 * child counts as handling the tag. rc14 routes every stanza through
 * `CB:<tag>` events, optionally narrowed by attributes or the first child; a tag with no such
 * event at all is one the SDK cannot process, ack or answer.
 */
export function handlesTag(ws: Listeners, tag: string): boolean {
  const exact = `${DEF_CALLBACK_PREFIX}${tag}`;
  return ws
    .eventNames()
    .some(
      (name) =>
        typeof name === 'string' &&
        (name === exact || name.startsWith(`${exact},`)),
    );
}

/** Whether a frame answers a query that is still waiting for it (rc14's `TAG:<id>` waiters). */
export function awaitedReply(
  ws: { listenerCount(name: string): number },
  frame: BinaryNode,
): boolean {
  const id = frame.attrs?.id;
  return (
    typeof id === 'string' && ws.listenerCount(`${DEF_TAG_PREFIX}${id}`) > 0
  );
}

/** The pending total the server announces in `<ib><offline_preview count=…>`. */
export function offlinePreviewCount(node: BinaryNode): number | null {
  const child = Array.isArray(node.content)
    ? node.content.find(
        (item): item is BinaryNode =>
          typeof item === 'object' &&
          item !== null &&
          (item as BinaryNode).tag === 'offline_preview',
      )
    : undefined;
  const count = child?.attrs?.count;
  return typeof count === 'string' && /^\d{1,6}$/.test(count)
    ? Number(count)
    : null;
}

/**
 * The ack the server names when it ends the stream for a missing one:
 * `<stream:error><ack class="status" …/></stream:error>` (Baileys #2858).
 */
export function demandedAckClass(node: BinaryNode): string | null {
  const child = Array.isArray(node.content)
    ? node.content.find(
        (item): item is BinaryNode =>
          typeof item === 'object' && item !== null && 'tag' in item,
      )
    : undefined;
  return child?.tag === 'ack'
    ? protocolValue('class', child.attrs?.class)
    : null;
}

export { protocolTag };
