import { tellChanged } from './bridge.ts';
import type { BridgeEvent } from './bridge.ts';

type Receiver = { receive: (event: BridgeEvent) => void };

/**
 * Hands each event of the bridge to all who follow it. Each one asks its runtime at once for what
 * it shows, and an account takes only a few reads at a time, in turn. So the open chat, whose
 * reads are short, asks before the counts and the lists, whose reads are long.
 */
export const inOrder =
  ({
    snoozes,
    everyone,
    accounts,
    agents,
    lists,
    others,
  }: Record<
    'snoozes' | 'everyone' | 'accounts' | 'agents' | 'lists',
    Receiver
  > & { others: readonly Receiver[] }) =>
  (event: BridgeEvent): void => {
    // For what the others count and show.
    snoozes.receive(event);
    // The journal says that an agent sent a message, or that it is the one on its way from here.
    // Read after the open chat, the message could have no mark, or be there twice, for a moment.
    everyone.receive(event);
    if (event.type === 'changed') tellChanged(event.account);
    accounts.receive(event);
    agents.receive(event);
    lists.receive(event);
    for (const other of others) other.receive(event);
  };
