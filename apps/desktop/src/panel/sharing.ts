import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import { SharedMessages, carries, touched } from './shared.ts';
import type { SharedKind } from './shared.ts';

/** What of this kind was sent in a chat, kept current while it is on screen. */
export function useShared(
  { account, status }: AccountView,
  jid: string,
  history: History,
  kind: SharedKind,
  /** How many to look for before it waits. Without it, a page. */
  enough?: number,
) {
  const [shared] = useState(
    () => new SharedMessages(call, account, jid, kind, enough),
  );
  const view = useSyncExternalStore(shared.subscribe, shared.snapshot);
  const connected = status === 'connected';
  useEffect(() => {
    if (!connected) return;
    shared.refresh();
    let before = history.snapshot();
    const unsubscribe = history.subscribe(() => {
      const after = history.snapshot();
      const what =
        before.loaded && before.messages !== after.messages
          ? touched(before.messages, after.messages, kind)
          : null;
      before = after;
      if (what === 'all') shared.refresh();
      else if (what === 'top') shared.arrived();
    });
    return () => {
      unsubscribe();
      shared.stop();
    };
  }, [shared, connected, history, kind]);
  return {
    ...view,
    shared,
    connected,
    /** Those with something to show. */
    found: view.messages.filter((message) => carries(message, kind)),
  };
}
