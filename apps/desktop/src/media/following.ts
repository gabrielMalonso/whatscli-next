import { onChanged } from '../bridge.ts';
import type { History } from '../conversation/history.ts';

/**
 * Keeps the messages of a chat read while one of them is in the player, also with another chat on
 * screen: what came meanwhile can play after it. It marks nothing as read. `onGone` runs once that
 * message was deleted.
 */
export function followIn(
  history: History,
  key: string,
  onGone: () => void,
): () => void {
  const release = history.hold();
  const read = () => {
    // On screen it is read already.
    if (!history.isOpen) void history.refresh(key);
  };
  const look = () => {
    const { messages } = history.snapshot();
    if (messages.find((message) => message.key === key)?.deletion) onGone();
  };
  const leave = [history.subscribe(look), onChanged(history.account, read)];
  read();
  return () => {
    leave.forEach((stop) => stop());
    release();
  };
}
