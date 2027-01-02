import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { AccountView } from '../accounts.ts';
import { onChanged } from '../bridge.ts';
import type { Shipping } from '../sending/shipping.ts';
import type { History } from './history.ts';
import { callsAmong } from './calls.ts';
import { itemsOf } from './message.ts';
import type { ChatCall, Message, Sender } from './message.ts';
import type { People } from './people.ts';
import { withOutgoing } from './outgoing.ts';
import type { Writing } from './writing.ts';

/**
 * What an open chat shows: its messages with those on their way, kept up to date while it is
 * open. Only for the chat on screen: it also settles its draft and drops from the outbox what
 * the runtime already lists.
 */
export function useReading({
  account,
  history,
  people,
  writing,
  shipping,
  messageId,
  turn,
}: {
  account: AccountView;
  history: History;
  people: People;
  writing: Writing;
  shipping: Shipping;
  /** The message to open at, or null for the newest. */
  messageId: string | null;
  /** Changes when the same message is chosen again. */
  turn: number;
}) {
  const id = account.account;
  const { jid } = history;
  const view = useSyncExternalStore(history.subscribe, history.snapshot);
  const version = useSyncExternalStore(people.subscribe, people.snapshot);
  const connected = account.status === 'connected';

  useEffect(() => {
    history.setOpen(true);
    return () => history.setOpen(false);
  }, [history]);
  useEffect(() => {
    if (!connected) return;
    void history.refresh();
    return onChanged(id, () => void history.refresh());
  }, [history, id, connected]);
  useEffect(() => {
    if (messageId !== null) history.seek(messageId, turn);
  }, [history, messageId, turn]);

  const senderOf = useCallback(
    (message: Message): Sender =>
      !message.fromMe
        ? 'other'
        : message.id !== null && people.journal.isAgent(message.id)
          ? 'agent'
          : 'own',
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The answers of `people` change with each version.
    [people, version],
  );
  // Both addresses of a proven person, and only those the runtime named: a number with nothing of
  // its own can still have a draft here, from before the person answered under the LID.
  const joined = view.chat?.joined ?? [];
  const named = (
    joined.includes(jid) ? joined : [jid, people.number(jid) ?? jid]
  ).join(' ');
  const jids = useMemo(() => [...new Set(named.split(' '))], [named]);
  const outbox = useSyncExternalStore(writing.subscribe, writing.outbox);
  const shipments = useSyncExternalStore(shipping.subscribe, shipping.outbox);
  const outgoing = useMemo(
    () =>
      [...outbox, ...shipments]
        .filter((item) => jids.includes(item.jid))
        .sort((one, other) => one.at - other.at),
    [outbox, shipments, jids],
  );
  // The files chosen under the other address of a person are also for this chat.
  const holder = useSyncExternalStore(
    shipping.subscribe,
    () => jids.find((one) => shipping.tray(one)) ?? jid,
  );
  const tray = useSyncExternalStore(shipping.subscribe, () =>
    shipping.tray(holder),
  );
  const { messages, recent, calls, hasOlder, hasNewer, loaded } = view;
  const keyOf = useCallback(
    (messageId: string) => people.journal.keyOf(messageId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The answers of `people` change with each version.
    [people, version],
  );
  // What is on its way is at the end of the conversation, also while the person is elsewhere.
  const further = hasOlder || hasNewer;
  const newest = useMemo(
    () => withOutgoing(recent, outgoing, id, further, keyOf),
    [recent, outgoing, id, further, keyOf],
  );
  const drawn = useCallback(
    (messages: readonly Message[], calls: readonly ChatCall[]) =>
      itemsOf(messages, senderOf, new Date(), calls),
    [senderOf],
  );
  const last = useMemo(
    () => drawn(newest, callsAmong(calls, recent, further, false)),
    [drawn, newest, calls, recent, further],
  );
  const items = useMemo(
    () =>
      hasNewer
        ? drawn(messages, callsAmong(calls, messages, hasOlder, true))
        : last,
    [hasNewer, hasOlder, drawn, messages, calls, last],
  );
  useEffect(() => {
    if (!loaded) return;
    writing.settle(jid, jids);
    // Two addresses that joined or separated can change the name on the header.
    people.reread(jid);
  }, [writing, people, loaded, jid, jids]);
  useEffect(() => {
    if (!loaded) return;
    writing.listed(jids, recent, keyOf);
    shipping.listed(jids, recent, keyOf);
  }, [writing, shipping, loaded, jids, recent, outgoing, keyOf]);
  // The runtime has it, and the next look at the journal can be a second away.
  const arrived = outgoing.some(({ messageId }) => messageId !== null);
  useEffect(() => {
    if (arrived && connected) void history.refresh();
  }, [history, arrived, connected]);
  return { view, senderOf, jids, outgoing, holder, tray, items, last };
}
