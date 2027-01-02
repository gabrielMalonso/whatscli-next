import { Channel, invoke } from '@tauri-apps/api/core';
import type { Selector } from './conversation/address.ts';

type Status =
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'wrong-account'
  /** The person turned it off here. */
  | 'inactive';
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
  /** What the app can do about it when the person asks. */
  next: 'turn-on' | 'choose-cli' | 'restart' | 'relink' | null;
  /** Its runtime goes on when the app ends. */
  keepRunning: boolean;
  /** Its runtime, on this computer, was turned on by someone else, who turns it off. */
  outside: boolean;
  /** The app itself made it. Agents can count on any other. */
  addedHere: boolean;
};
export type BridgeEvent =
  | {
      type: 'accounts';
      accounts: AccountState[];
      muted: Mute[];
      snoozed: Snooze[];
    }
  | ({ type: 'state' } & AccountState)
  | { type: 'changed'; account: string };

/** The commands this interface uses so far. The Rust side decides what is allowed. */
export type ReadCommand =
  | {
      command: 'chats';
      limit: number;
      offset: number;
      /** `last-message-text` also says what it has. An older runtime refuses it as wrong. */
      include?: ('contact' | 'last-message' | 'last-message-text')[];
      unread?: true;
      archived?: true | 'not-true';
      /** Only chats where a person wrote. An older runtime ignores it. */
      withMessages?: true;
      /** Only the pinned ones, the last one pinned first. An older runtime ignores it. */
      pinned?: true;
    }
  | { command: 'status' }
  | { command: 'chat' | 'contact'; jid: string }
  /** `members` also tells who is in it. An older runtime ignores it. */
  | { command: 'group'; jid: string; members?: true }
  | {
      command: 'messages';
      jid: string;
      limit: number;
      offset: number;
      /** `receipt-people`: who the numbers of an own message in a group are. An older runtime
       * refuses it as wrong. */
      include?: ('media-preview' | 'receipt-people')[];
      /** Only messages with one. The answer is then an object; an older runtime ignores this. */
      has?: 'media' | 'documents' | 'links';
      /** The `next` of the answer before, or the `before` of `messages-since`. */
      beforeId?: string;
      /** The `next` of `messages-since`, and of each answer to this. The oldest message first. */
      afterId?: string;
    }
  /** From an instant on, the oldest message first. An older runtime refuses it as wrong. */
  | {
      command: 'messages-since';
      jid: string;
      since: string;
      timeZone: string;
      limit: number;
      include?: ('media-preview' | 'receipt-people')[];
    }
  /** The days of a month (`YYYY-MM`), as numbers, that have a message here. An older runtime refuses it. */
  | { command: 'message-days'; jid: string; month: string; timeZone: string }
  | {
      command: 'search';
      query: string;
      /** Only this conversation. */
      jid?: string;
      limit: number;
      offset: number;
    }
  /** The newest message first. An older runtime refuses it as wrong. */
  | { command: 'starred'; limit: number; offset: number }
  | { command: 'events'; after: number; tail?: number; kind: string }
  /** Of one person or group, the last one first. An older runtime refuses it as wrong. */
  | { command: 'calls'; jid: string; limit: number; offset: number }
  /** The newest message first. An older runtime refuses it as wrong. */
  | { command: 'pinned-messages'; jid: string }
  /** At once what the runtime has; it asks WhatsApp for the others. An older one refuses it. */
  | { command: 'profile-pictures'; jids: string[] }
  /** The stickers that the account can send, the newest first. An older runtime refuses it. */
  | { command: 'stickers'; list: 'favorites' | 'recent'; limit: number }
  /** Asks WhatsApp about one number, on a click: a first message only goes to one it confirms. */
  | { command: 'resolve'; phone: string }
  /** By the number, as WhatsApp has them now. It can take long. An older runtime refuses it. */
  | { command: 'saved-contact'; jid: string }
  | { command: 'request'; key: string };

/** How a person is in the contacts of the account, as `saved-contact` says it. */
export type ContactSeen =
  | { saved: false }
  | {
      saved: true;
      firstName: string;
      lastName: string;
      /** Whether it is in the phone's own contacts too. Null when WhatsApp does not say. */
      onPhone: boolean | null;
    };

/** How long a message stays pinned. */
export type PinDuration = '24h' | '7d' | 'forever';

/**
 * Puts a sticker among the favorites of WhatsApp, or takes it out: by the SHA-256 of its file, or as
 * that of one message. An older runtime refuses it as wrong.
 */
type FavoriteCommand = {
  command: 'favorite-sticker';
  key: string;
  value: boolean;
} & ({ sticker: string } | { jid: string; target: Selector });

/** What the owner does here. The Rust side has its own closed list and checks each one. */
export type ActionCommand = FavoriteCommand | ChatCommand;
/**
 * A text, or one that mentions people of its group, with `@` and the digits of each address. An
 * older runtime refuses the second as wrong, so it never goes without them.
 */
export type SentText =
  | string
  | {
      text: string;
      mentions?: string[];
      /** Everyone in the group, as `@all`. Never in an edit. */
      mentionsEveryone?: true;
    };
type ChatCommand = { key: string; jid: string } & (
  | { command: 'send'; text: SentText; quote?: Selector }
  | {
      command: 'react';
      target: Selector;
      emoji?: string;
      remove?: true;
      waitAckMs: number;
    }
  /** To a chat of the same account, from any chat of it. */
  | { command: 'forward'; source: Selector & { jid: string } }
  /** One that the account has, by the SHA-256 of its file. */
  | {
      command: 'send-sticker';
      sticker: string;
      quote?: Selector;
      /** Only its picture goes, because the person chose so. */
      withoutSound?: true;
    }
  /** By the number. It is refused when the contact is no longer as it `was`. */
  | {
      command: 'save-contact';
      firstName: string;
      lastName: string;
      onPhone: boolean | null;
      was: ContactSeen;
    }
  /**
   * This and the marks below are answered once they are saved, before WhatsApp has them, with
   * `queued`. A runtime from before that ignores it, and answers at the end.
   */
  | { command: 'pin'; value: boolean; queued: true }
  /** For everyone, only an own message, and it waits for WhatsApp to accept it. */
  | {
      command: 'delete';
      target: Selector;
      for: 'everyone' | 'me';
      waitAckMs?: number;
    }
  /** Only the text or caption of an own message. */
  | { command: 'edit'; target: Selector; text: SentText; waitAckMs: number }
  /** Only for the account. */
  | { command: 'star'; target: Selector; value: boolean }
  /** For everyone in the chat. Only a pin has a duration. */
  | {
      command: 'pin-message';
      target: Selector;
      value: boolean;
      duration?: PinDuration;
      waitAckMs: number;
    }
  | {
      command: 'archive' | 'mark-read';
      value: boolean;
      /** The newest incoming message on screen; null when there was none. */
      ifLatestIncoming: string | null;
      /**
       * One without content, which may never come, does not refuse it. A runtime from before that
       * ignores it.
       */
      allowUnavailable: true;
      queued: true;
    }
);

/** Whether an account has, or can have, something that was not read yet. */
export const isChange = (
  event: BridgeEvent,
): event is Extract<BridgeEvent, { account: string }> =>
  event.type === 'changed' ||
  (event.type === 'state' && event.status === 'connected');

/** A file of the owner. The Rust side tells the rest from its bytes. */
export type FileRequest = {
  key: string;
  jid: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  /** Only of a document. */
  fileName?: string;
  mimetype?: string;
  caption?: SentText;
  quote?: Selector;
  width?: number;
  height?: number;
  /** Of a video or an audio, whole. */
  seconds?: number;
  thumbnail?: string;
  /** An audio recorded here, with its 64 bars from 0 to 100, in base64. Never one alone. */
  voice?: true;
  waveform?: string;
};
/** How many bytes left, then that all did, then that WhatsApp has them. */
export type SendProgress = number | 'whole' | 'uploaded';
/**
 * Sends one file, at most once, and fails as `Act` does. `cancelMedia` with its ticket gives it
 * up while it is not whole.
 */
export type SendMedia = (
  account: string,
  ticket: string,
  request: FileRequest,
  file: Blob,
  onProgress: (progress: SendProgress) => void,
) => Promise<unknown>;

export const sendMedia: SendMedia = async (
  account,
  ticket,
  request,
  file,
  onProgress,
) => {
  const progress = new Channel<SendProgress>();
  progress.onmessage = onProgress;
  const head = new TextEncoder().encode(
    JSON.stringify({ account, ticket, request, progress }),
  );
  // One body for both, because only a whole body goes as bytes: the length of the head, it,
  // and the file.
  const body = new Uint8Array(4 + head.length + file.size);
  new DataView(body.buffer).setUint32(0, head.length);
  body.set(head, 4);
  try {
    body.set(new Uint8Array(await file.arrayBuffer()), 4 + head.length);
  } catch {
    throw {
      code: 'SEND_GONE',
      message: 'O arquivo mudou ou não está mais no lugar.',
      sent: 'no',
    };
  }
  return invoke('send_media', body);
};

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

/** What the person changes in an account of this app. It resolves once it is so. */
export type AccountChange =
  | { change: 'activate' | 'deactivate' | 'turn-on' | 'restart' }
  | { change: 'rename'; name: string }
  | { change: 'keep-running'; value: boolean }
  /** `unlink` also takes it out of the phone: never one of another computer. */
  | { change: 'remove'; unlink: boolean };

export const manageAccount = (
  account: string,
  change: AccountChange,
): Promise<void> => invoke('manage_account', { account, change });

/** Puts all the accounts of this app in this order, by their numbers. */
export const arrangeAccounts = (accounts: string[]): Promise<void> =>
  invoke('arrange_accounts', { accounts });

/** The person shows where whatscli-next is. False when they gave up. */
export const chooseCli = (): Promise<boolean> => invoke('choose_cli');

/** Where an account that is being added is, as `Step` in `pairing.rs`. */
export type PairingStep =
  | { step: 'waiting' | 'linking' }
  /** WhatsApp cannot be reached, and the runtime goes on trying. */
  | { step: 'offline' }
  /** The window was hidden for long: no more QRs come until the person asks again. */
  | { step: 'paused' }
  /** Whoever reads it links the account: it stays in memory only. */
  | { step: 'qr'; png: string }
  /** The code that was asked for is no longer good. */
  | { step: 'code-over' }
  /** Another number read the QR of an account that was out: nothing changed. */
  | { step: 'other-number' }
  /** The second one is of a number that the app already has: nothing was added. */
  | { step: 'linked' | 'already-here'; number: string };

/** Starts to add an account. It resolves when the phone confirms, or when someone gave up. */
export const pair = (onStep: (step: PairingStep) => void): Promise<void> => {
  const channel = new Channel<PairingStep>();
  channel.onmessage = onStep;
  return invoke('pair', { channel });
};

/** The same for an account that the phone took out, which then connects by itself. */
export const relink = (
  account: string,
  onStep: (step: PairingStep) => void,
): Promise<void> => {
  const channel = new Channel<PairingStep>();
  channel.onmessage = onStep;
  return invoke('relink', { account, channel });
};

export const relinkingCode = (account: string): Promise<string> =>
  invoke('relinking_code', { account });

/** The account stays as it was, unless the phone has confirmed. */
export const stopRelinking = (account: string): Promise<void> =>
  invoke('stop_relinking', { account });

/** The code to type in the phone with this number. */
export const codeFor = (phone: string): Promise<string> =>
  invoke('pairing_code', { phone });

/** False when the phone has confirmed: then only the name is missing. */
export const stopPairing = (): Promise<boolean> => invoke('stop_pairing');

export const finishPairing = (name: string): Promise<void> =>
  invoke('finish_pairing', { name });

/** Which file of which message, and how it will be shown. */
export type MediaRequest = {
  jid: string;
  messageId: string;
  fromMe: boolean;
  participant?: string;
  /** The phone may be asked for a file WhatsApp no longer has. */
  reupload?: boolean;
  show: 'image' | 'audio' | 'video' | 'pdf' | 'text';
  /** The other file of a sticker, which is an audio. The phone is never asked for it. */
  sound?: true;
};

/** A sticker of the account, by the SHA-256 of its file: it can be of no message. */
export type StickerRequest = {
  sticker: string;
  reupload?: boolean;
  show: 'image' | 'audio';
  sound?: true;
};

/** A whole file, in memory only. The Rust side tells its type from its bytes. */
export async function bringMedia(
  account: string,
  ticket: string,
  request: MediaRequest | StickerRequest,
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

/** The type of a file of this computer, by the same rule: from its first bytes, or from all of a text. */
export const typeOf = (
  show: MediaRequest['show'],
  bytes: ArrayBuffer,
): Promise<string> =>
  invoke('type_of', bytes, { headers: { show: JSON.stringify(show) } });

/** Saves the file in the folder of the downloads, or where the person chooses. False when they chose no place. */
export function saveMedia(
  account: string,
  ticket: string,
  request: Omit<MediaRequest, 'show'>,
  /**
   * The name is a suggestion. With `ask`, or if the settings say so, the system asks for the place.
   * `folder` is the ticket of one that `placeForSeveral` asked for, and then nothing is asked.
   */
  place: { name: string; ask: boolean; folder: string | null },
  /** Hears 0 once the place is known, how many bytes are here, and null when it is written. */
  onArrived: (bytes: number | null) => void,
): Promise<boolean> {
  const arrived = new Channel<number | null>();
  arrived.onmessage = onArrived;
  return invoke('save_media', { account, ticket, request, place, arrived });
}

/** The name of the folder of the downloads. The page never learns where it is. */
export const downloadsFolder = (): Promise<string | null> =>
  invoke('downloads_folder');

/** Asks the person for another. Its name, or null when they chose none. */
export const chooseDownloads = (): Promise<string | null> =>
  invoke('choose_downloads');

/**
 * Asks once for the folder of several files, with `ask` or if the settings say so. True when `ticket`
 * now names it, false when they go to the downloads, and null when the person gave up.
 */
export const placeForSeveral = (
  ticket: string,
  ask: boolean,
): Promise<boolean | null> => invoke('place_for_several', { ticket, ask });

/** Shows in their folder the files that these tickets saved. It opens none. */
export const showDownloads = (tickets: readonly string[]): Promise<void> =>
  invoke('show_downloads', { tickets });

/** `parts` say the same as `text`, each from its second of the audio on. It can be empty. */
export type Said = {
  text: string;
  parts: readonly { text: string; start: number }[];
};

/** The words of one audio, from Groq. The Rust side brings the audio and sends it. */
export const transcribe = (
  account: string,
  ticket: string,
  request: MediaRequest,
): Promise<Said> => invoke('transcribe', { account, ticket, request });

/** Keeps the key of Groq, or forgets it with null. There is no way to read it. */
export const setGroqKey = (key: string | null): Promise<void> =>
  invoke('set_groq_key', { key });

/** A page of the web, in the browser. Only on a click; the Rust side checks the address. */
export const openAddress = (address: string): Promise<void> =>
  invoke('open_link', { address });

/** Whether a key is kept. It never says which. */
export const hasGroqKey = (): Promise<boolean> => invoke('has_groq_key');

/** A chat that the owner muted here. Neither WhatsApp nor the runtime knows. */
export type Mute = {
  account: string;
  /** Every address of the chat. */
  jids: string[];
  /** In milliseconds, or null until the owner says otherwise. */
  until: number | null;
};
export type Lasts = '8h' | '1w' | 'always';

/** Mutes a chat for the notifications of this app, or unmutes it. Resolves to every muted one. */
export const setMuted = (
  account: string,
  jids: readonly string[],
  lasts: Lasts | null,
): Promise<Mute[]> => invoke('set_muted', { account, jids, lasts });

/** Each one is `--choice-…` in the theme. */
export type Color =
  | 'green'
  | 'lime'
  | 'yellow'
  | 'orange'
  | 'coral'
  | 'red'
  | 'pink'
  | 'magenta'
  | 'violet'
  | 'blue'
  | 'sky'
  | 'cyan'
  | 'turquoise'
  | 'white';

/** Each one is `[data-background]` in the theme. */
export type Background =
  'black' | 'coal' | 'plum' | 'ocean' | 'forest' | 'ember' | 'iris';

/** Hundredths. The steps are also in `Zoom` of the bridge. */
export type Zoom = 80 | 90 | 100 | 110 | 125 | 150;

/** The measures of each one are in `src/sending/picture.ts`. */
export type PhotoQuality = 'standard' | 'high';

/**
 * What the person chose in the settings of this app, as in `preferences.rs`. The Rust side keeps
 * it, gives a value to what is missing, and notifies by it.
 */
export type PreferenceValues = {
  /** Of the app, and of each account without one of its own. */
  color: Color;
  /** Of an account, by its number. It can have accounts that the app no longer has. */
  colors: Readonly<Record<string, Color>>;
  /** `auto` is as the system. The Rust side gives it to the window too. */
  theme: 'dark' | 'light' | 'auto';
  /** What is behind everything, in both themes. The Rust side gives it to the window too. */
  background: Background;
  /** The drawing behind the messages. */
  pattern: boolean;
  /** Lower rows in the list. */
  compact: boolean;
  /** How things move: `[data-pace]` in the theme. */
  pace: 'calm' | 'natural' | 'loose';
  /** How large everything is. The Rust side draws the window so, as it keeps it. */
  zoom: Zoom;
  notify: boolean;
  text: boolean;
  sound: boolean;
  groups: boolean;
  /** A sound when a message written here is accepted. */
  soundSent: boolean;
  quiet: boolean;
  /** Hours of the day, from 0 to 23. */
  quietFrom: number;
  quietTo: number;
  /** What the system calls it, or empty for the one that the system uses. */
  microphone: string;
  /** How much louder a voice message is recorded, in dB: a whole number from 0 to 30. */
  recordingVolume: number;
  /** Takes the noise out of what is recorded. */
  reduceNoise: boolean;
  /** The person hears the others from speakers, which the microphone hears too. */
  speakers: boolean;
  /** How fast a voice message begins to play. */
  voiceRate: '1' | '1.5' | '2';
  /** Enter sends what is written. Without it, Enter breaks the line. */
  enterSends: boolean;
  /** The system underlines the words that it does not know. */
  spelling: boolean;
  /** A `:)` that is typed becomes an emoji. */
  smileys: boolean;
  /** How large and how good a photo goes. */
  photoQuality: PhotoQuality;
  /** Every file that is saved asks for its place. */
  askWhere: boolean;
  /** The emoji of late in texts, and in reactions of the panel: the last one first. */
  emojiUsed: readonly string[];
  emojiReacted: readonly string[];
  /** Those that the person put in the menu of a message, in their order. */
  emojiOwn: readonly string[];
  /**
   * The sends of agents that nobody confirmed and that the person went to see, for the days that
   * they ask for them: the ID of each message, which is random, and when it was sent.
   */
  agentsSeen: Readonly<Record<string, number>>;
  /** The chats that are away show below their heading, in every list. */
  awayOpen: boolean;
  /** The app also takes the versions that are not for everyone yet. */
  testVersions: boolean;
  /** The skins last chosen for an emoji, by the one without them: `1` to `5`, one or two. */
  emojiTones: Readonly<Record<string, string>>;
};

export const readPreferences = (): Promise<PreferenceValues> =>
  invoke('preferences');

/** Rejects when they could not be kept, and then nothing changed. */
export const keepPreferences = (preferences: PreferenceValues): Promise<void> =>
  invoke('set_preferences', { preferences });

/** A newer version of the app waits, or did not go in and this one went on. */
export type UpdateTold = 'ready' | 'failed' | null;
/** A look for a newer version: each step of it and, for who asked, what came of it. */
export type UpdateLooking =
  'asking' | 'bringing' | 'nothing' | 'unreachable' | null;
export type AppAbout = {
  version: string;
  /** Whether this app can update itself. */
  updates: boolean;
};

export const aboutApp = (): Promise<AppAbout> => invoke('about_app');

/** Looks for a newer version now, and brings it. The channel says each step. */
export const lookForUpdate = (): Promise<void> => invoke('look_for_update');

/** Ends the app and opens it with the version that waits. Rejects while something is being sent. */
export const restartToUpdate = (): Promise<void> => invoke('restart_to_update');

/** What was written in each account and did not go, from before the app ended. */
export const readDrafts = (): Promise<Record<string, unknown>> =>
  invoke('drafts');

/** Rejects when they could not be written, now or the last time. */
export const keepDrafts = (
  account: string,
  kept: object | null,
  now: boolean,
): Promise<void> => invoke('keep_drafts', { account, kept, now });

/** A chat that is out of the list of this app until a time. Only this app knows. */
export type Snooze = {
  account: string;
  /** Every address of the chat. */
  jids: string[];
  /** In milliseconds. */
  until: number;
  /** The newest message that had come. With another one, someone wrote. */
  incoming: string | null;
  /** The activity of the chat, in seconds. */
  activity: number | null;
};

/** Snoozes a chat, or brings it back with null. Resolves to every snoozed one. */
export const setSnoozed = (
  account: string,
  jids: readonly string[],
  until: Pick<Snooze, 'until' | 'incoming' | 'activity'> | null,
): Promise<Snooze[]> => invoke('set_snoozed', { account, jids, until });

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

/** Runs what `onChanged` was given for that account. `inOrder` says when. */
export const tellChanged = (account: string): void =>
  changeListeners.get(account)?.forEach((listener) => listener());

/** Starts with every account's state. Rejects with why there are no accounts. */
export function subscribe(
  onEvent: (event: BridgeEvent) => void,
  /** The app was asked to end, and stays until it is asked again. `loses`: something on its way
   * would be lost. */
  onClosing: (loses: boolean) => void,
  /** The notification of a chat was clicked. */
  onOpen: (account: string, jid: string) => void,
  /** An account is no longer in the app. */
  onRemoved: (account: string) => void,
  onUpdate: (told: UpdateTold, looking: UpdateLooking) => void,
): Promise<void> {
  const channel = new Channel<
    | BridgeEvent
    | { type: 'closing'; loses: boolean }
    | { type: 'open'; account: string; jid: string }
    | { type: 'removed'; account: string }
    | { type: 'update'; told: UpdateTold; looking: UpdateLooking }
  >();
  channel.onmessage = (event) => {
    if (event.type === 'closing') return onClosing(event.loses);
    if (event.type === 'open') return onOpen(event.account, event.jid);
    if (event.type === 'removed') return onRemoved(event.account);
    if (event.type === 'update') return onUpdate(event.told, event.looking);
    onEvent(event);
  };
  return invoke('subscribe', { channel });
}

const waiting = new Set<string>();
/**
 * For each kind of action that can wait for its turn here, where closing the app would lose it.
 * While any does, the first request to close is held, and no account is turned off or removed. A
 * text does neither: it is kept, and is back in its box when the app opens.
 */
export const holdClosing =
  (kind: string) =>
  (waits: boolean): void => {
    if (waits) waiting.add(kind);
    else waiting.delete(kind);
    void invoke('set_waiting', { waiting: waiting.size > 0 });
  };
export const setVisible = (visible: boolean): Promise<void> =>
  invoke('set_visible', { visible });

/** Moves the window with the mouse, whose button is down, until it is up. */
export const dragWindow = (): Promise<void> =>
  invoke('plugin:window|start_dragging');
/** Makes the window as large as fits, or as it was. */
export const zoomWindow = (): Promise<void> =>
  invoke('plugin:window|internal_toggle_maximize');

/** The chat on screen, which the system does not notify while the window has the keyboard. */
export const setOpenChat = (
  open: [account: string, jid: string] | null,
): Promise<void> => invoke('set_open_chat', { open });
