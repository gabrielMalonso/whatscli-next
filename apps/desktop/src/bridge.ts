import { Channel, invoke } from '@tauri-apps/api/core';
import type { Selector } from './conversation/address.ts';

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
      /** Only chats where a person wrote. An older runtime ignores it. */
      withMessages?: true;
    }
  | { command: 'status' }
  | { command: 'chat' | 'contact' | 'group'; jid: string }
  | {
      command: 'messages';
      jid: string;
      limit: number;
      offset: number;
      include?: 'media-preview'[];
    }
  | {
      command: 'search';
      query: string;
      /** Only this conversation. */
      jid?: string;
      limit: number;
      offset: number;
    }
  | { command: 'events'; after: number; tail?: number; kind: string }
  | { command: 'request'; key: string };

/** What the owner does here. The Rust side has its own closed list and checks each one. */
export type ActionCommand = { key: string; jid: string } & (
  | { command: 'send'; text: string; quote?: Selector }
  | {
      command: 'react';
      target: Selector;
      emoji?: string;
      remove?: true;
      waitAckMs: number;
    }
  /** To a chat of the same account, from any chat of it. */
  | { command: 'forward'; source: Selector & { jid: string } }
  | {
      command: 'archive' | 'mark-read';
      value: boolean;
      /** The newest incoming message on screen; null when there was none. */
      ifLatestIncoming: string | null;
    }
);

/** Whether an account has, or can have, something that was not read yet. */
export const isChange = (
  event: BridgeEvent,
): event is Extract<BridgeEvent, { account: string }> =>
  event.type === 'changed' ||
  (event.type === 'state' && event.status === 'connected');

/** What a runtime answers is untrusted: check it before use. */
export type Call = (account: string, command: ReadCommand) => Promise<unknown>;

export const call: Call = (account, command) =>
  invoke('call', { account, command });

/**
 * Does one thing, at most once, and is never called again for the same key. It rejects with
 * `sent: 'no'` only when nothing was done; with anything else, it may have been.
 */
export type Act = (account: string, command: ActionCommand) => Promise<unknown>;

export const act: Act = (account, command) =>
  invoke('act', { account, command });

/** Which file of which message, and how it will be shown. */
export type MediaRequest = {
  jid: string;
  messageId: string;
  fromMe: boolean;
  participant?: string;
  /** The phone may be asked for a file WhatsApp no longer has. */
  reupload?: boolean;
  show: 'image' | 'audio' | 'video' | 'pdf';
};

/** A whole file, in memory only. The Rust side tells its type from its bytes. */
export async function bringMedia(
  account: string,
  ticket: string,
  request: MediaRequest,
  /** Hears how many bytes are here, now and then. */
  onArrived: (bytes: number) => void,
): Promise<Blob> {
  const arrived = new Channel<number>();
  arrived.onmessage = onArrived;
  const answer = new Uint8Array(
    await invoke<ArrayBuffer>('media', { account, ticket, request, arrived }),
  );
  // The type is at the end, and after it one byte with its length.
  const end = answer.length - 1 - answer.at(-1)!;
  const type = new TextDecoder().decode(answer.subarray(end, -1));
  return new Blob([answer.subarray(0, end)], { type });
}

/** Saves the file where the person chooses. False when they chose no place. */
export function saveMedia(
  account: string,
  ticket: string,
  request: Omit<MediaRequest, 'show'>,
  /** A suggestion. */
  name: string,
  /** Hears 0 once the place is chosen, how many bytes are here, and null when it is written. */
  onArrived: (bytes: number | null) => void,
): Promise<boolean> {
  const arrived = new Channel<number | null>();
  arrived.onmessage = onArrived;
  return invoke('save_media', { account, ticket, request, name, arrived });
}

/** The words of one audio, from Groq. The Rust side brings the audio and sends it. */
export const transcribe = (
  account: string,
  ticket: string,
  request: MediaRequest,
): Promise<string> => invoke('transcribe', { account, ticket, request });

/** Keeps the key of Groq, or forgets it with null. There is no way to read it. */
export const setGroqKey = (key: string | null): Promise<void> =>
  invoke('set_groq_key', { key });

/** Must be done before a frame goes to that address, each time; and with null once it is closed. */
export const openDocument = (url: string | null): Promise<void> =>
  invoke('open_document', { url });

/** Ends the transfer with that ticket, if it still runs. */
export const cancelMedia = (ticket: string): void =>
  void invoke('cancel_media', { ticket });

const changeListeners = new Map<string, Set<() => void>>();

/** Runs `listener` whenever something changed in one account. Returns how to stop it. */
export function onChanged(account: string, listener: () => void): () => void {
  const listeners = changeListeners.get(account) ?? new Set();
  changeListeners.set(account, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Starts with every account's state. Rejects with why there are no accounts. */
export function subscribe(
  onEvent: (event: BridgeEvent) => void,
  /** The window was asked to close while an action is on its way, and stayed open. */
  onClosing: () => void,
  /** The notification of a chat was clicked. */
  onOpen: (account: string, jid: string) => void,
): Promise<void> {
  const channel = new Channel<
    | BridgeEvent
    | { type: 'closing' }
    | { type: 'open'; account: string; jid: string }
  >();
  channel.onmessage = (event) => {
    if (event.type === 'closing') return onClosing();
    if (event.type === 'open') return onOpen(event.account, event.jid);
    onEvent(event);
    if (event.type === 'changed')
      changeListeners.get(event.account)?.forEach((listener) => listener());
  };
  return invoke('subscribe', { channel });
}

/** Whether something chosen here waits for its turn, which closing the app would lose. */
export const setWaiting = (waiting: boolean): Promise<void> =>
  invoke('set_waiting', { waiting });
export const setVisible = (visible: boolean): Promise<void> =>
  invoke('set_visible', { visible });

/** The chat on screen, which the system does not notify while the window has the keyboard. */
export const setOpenChat = (
  open: [account: string, jid: string] | null,
): Promise<void> => invoke('set_open_chat', { open });
