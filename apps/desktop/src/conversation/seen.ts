import { useEffect, useState } from 'react';
import type { AccountView } from '../accounts.ts';
import type { Marking } from '../actions/marking.ts';
import type { ListModel } from '../list/model.ts';
import type { ChatRow } from '../list/rows.ts';
import { writable } from './address.ts';
import type { History } from './history.ts';

/** Going quickly through several chats reads none of them. */
export const restMs = 500;

/** The open chat. Each answer is as things are by then. */
export type Sight = {
  /** As its list has it, or undefined while it was not read there. */
  chat: () => ChatRow | undefined;
  /** It can be marked now, and the person has it in front of them. */
  inUse: (chat: ChatRow) => boolean;
  /** Whether its messages were read, and that one, if any, is among them. */
  has: (id: string | null) => boolean;
  /** Whether the end of the conversation is on screen. */
  atEnd: () => boolean;
  /** Reads it, up to the newest message that it shows. */
  mark: (chat: ChatRow) => void;
};

/**
 * Reads a chat that the person sees, as WhatsApp does (decision of the owner, 2026-12-29). From
 * when it is opened until it is left, it asks at most once for each newest message. So one that
 * was marked unread meanwhile, here or on the phone, stays unread, and a failure is only tried
 * again when the person comes back.
 */
export class Seen {
  private sight: Sight | null = null;
  /** The newest incoming message when the chat was opened, null for none. */
  private first: string | null | undefined;
  /** The one that needs nothing more: it was asked for, or was read already. */
  private over: string | null | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** What is on screen from here on. */
  look(sight: Sight): void {
    this.sight = sight;
    this.check();
  }

  /** Something changed. */
  readonly check = (): void => {
    if (!this.due()) return this.stop();
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const chat = this.due();
      if (!chat) return;
      this.over = chat.latestIncoming;
      this.sight!.mark(chat);
    }, restMs);
  };

  /** Another chat, or the list, is on screen. */
  readonly leave = (): void => {
    this.stop();
    this.sight = null;
    this.first = this.over = undefined;
  };

  private stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The chat, when the person sees a newest message of it that is still unread. */
  private due(): ChatRow | null {
    const { sight } = this;
    const chat = sight?.chat();
    const newest = chat?.latestIncoming;
    // An older runtime does not say it, and without it there is nothing to guard with.
    if (!sight || !chat || newest === undefined) return null;
    if (this.first === undefined) this.first = newest;
    if (chat.unread === false)
      this.over = chat.readUpTo === undefined ? newest : chat.readUpTo;
    return chat.unread === true &&
      newest !== this.over &&
      // The last one stored can be too old to be there, after WhatsApp sent the history.
      sight.has(chat.incomingIsOld ? null : newest) &&
      // What came after it was opened is seen at the end alone.
      (newest === this.first || sight.atEnd()) &&
      sight.inUse(chat)
      ? chat
      : null;
  }
}

/** Reads the open chat as the person sees it. Returns what to call when they come to its end. */
export function useSeen({
  account,
  history,
  list,
  marking,
  left,
  inSight,
}: {
  account: AccountView;
  history: History;
  list: ListModel;
  marking: Marking;
  /** The list has the screen, in a narrow window: to come back is to open it again. */
  left: boolean;
  /** Nothing of the app is over it. */
  inSight: () => boolean;
}): () => void {
  const [seen] = useState(() => new Seen());
  // Both as it is left and as it is opened again.
  useEffect(() => seen.leave, [seen, left]);
  useEffect(() =>
    seen.look({
      chat: () => list.rowOf(history.jid),
      inUse: ({ jid }) =>
        account.status === 'connected' &&
        account.online === true &&
        writable(jid) &&
        // Not hidden, and not behind another window.
        document.visibilityState === 'visible' &&
        document.hasFocus() &&
        // Such as an open photo.
        !document.querySelector('dialog[open]') &&
        inSight(),
      has: (id) => {
        const { loaded, hasNewer, messages } = history.snapshot();
        return (
          loaded &&
          // Before all that is new, the person sees none of it.
          !hasNewer &&
          (id === null || messages.some((message) => message.id === id))
        );
      },
      atEnd: () => history.place === null,
      mark: (chat) => marking.saw(chat),
    }),
  );
  useEffect(() => list.subscribe(seen.check), [list, seen]);
  useEffect(() => {
    window.addEventListener('focus', seen.check);
    document.addEventListener('visibilitychange', seen.check);
    // It does not bubble.
    document.addEventListener('close', seen.check, true);
    return () => {
      window.removeEventListener('focus', seen.check);
      document.removeEventListener('visibilitychange', seen.check);
      document.removeEventListener('close', seen.check, true);
    };
  }, [seen]);
  const { unread } = history.snapshot().chat ?? {};
  // It can be further down than its list was read, as when a search found it.
  useEffect(() => {
    if (unread) list.seek(history.jid, { unread: true });
  }, [list, history, unread]);
  return seen.check;
}
