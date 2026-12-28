import { Channel, invoke } from '@tauri-apps/api/core';

export type Status = 'connecting' | 'connected' | 'offline' | 'wrong-account';
/** As in the Rust bridge. `account` is the expected number and names it everywhere. */
export type AccountState = {
  account: string;
  name: string;
  /** The SSH host, or null for a runtime on this machine. */
  host: string | null;
  status: Status;
  /** Whether the runtime is connected to WhatsApp; null while unknown. */
  online: boolean | null;
  reason: string | null;
  /** For the person to run. The app never runs it. */
  command: string | null;
};
export type BridgeEvent =
  | { type: 'accounts'; accounts: AccountState[] }
  | ({ type: 'state' } & AccountState)
  | { type: 'changed'; account: string };

/** The commands this interface uses so far. The Rust side decides what is allowed. */
export type ReadCommand =
  | {
      command: 'chats';
      limit: number;
      offset: number;
      include?: ('contact' | 'last-message')[];
      unread?: boolean | 'unknown' | 'not-true';
      archived?: boolean | 'unknown' | 'not-true';
    }
  | { command: 'messages'; jid: string; limit: number; offset: number }
  | { command: 'search'; query: string; limit: number; offset: number }
  | { command: 'contact'; jid: string }
  | { command: 'events'; after: number; kind: string };
/** What a runtime answers is untrusted: check it before use. */
export type Call = (account: string, command: ReadCommand) => Promise<unknown>;

export const call: Call = (account, command) =>
  invoke('call', { account, command });

/** Starts with every account's state. Rejects with why there are no accounts. */
export function subscribe(
  onEvent: (event: BridgeEvent) => void,
): Promise<void> {
  const channel = new Channel<BridgeEvent>();
  channel.onmessage = onEvent;
  return invoke('subscribe', { channel });
}

export const setVisible = (visible: boolean): Promise<void> =>
  invoke('set_visible', { visible });
