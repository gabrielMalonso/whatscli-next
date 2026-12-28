import type { Message } from './tui-types.js';
import { safeText } from './tui-screen.js';
import { kindOf } from './tui-bubble.js';

/** A chat with what arrived in it. `jids` are both of a proven person. */
export type Arrival = {
  jid: string;
  jids: readonly string[];
  name: string;
  messages: { message: Message; at: number }[];
};

/** Arrivals wait this long, so chats that arrive together share one notification. */
const gatherMs = 2000;
/** Ghostty drops a second notification within 1 second, or 5 when it is identical. */
const spacingMs = 10000;
/** A chat is quiet this long before it notifies again. */
const quietMs = 30000;
/** A message that took longer than this to be stored is an old one. */
const oldSeconds = 300;
/** Ghostty ignores a title of 256 bytes or more, and an OSC of more than 2048. */
const nameLength = 40;

/** One field of an OSC sequence: no control character, separator or excess length. */
function field(text: string): string {
  const characters = [
    ...safeText(text).replaceAll(';', ',').replace(/\s+/g, ' ').trim(),
  ];
  return characters.length > nameLength
    ? `${characters.slice(0, nameLength - 1).join('')}…`
    : characters.join('');
}

/** OSC 2. `unread` is the number of the unread filter, null when unknown. */
export const windowTitle = (label: string, unread: number | null): string =>
  `\x1b]2;${unread ? `(${unread}) ` : ''}${field(label)} · WhatsApp\x07`;

/** OSC 777: unlike OSC 9 it has a title, and no text in it is a ConEmu command. */
const notification = (title: string, body: string): string =>
  `\x1b]777;notify;${field(title) || 'Contato'};${body}\x07`;

/** Content that is about a call or another message. */
const notices = new Set([
  'call',
  'pinInChatMessage',
  'keepInChatMessage',
  'encEventResponseMessage',
]);

/** Something a person wrote just now, readable, and not an edit or a notice. */
const isNew = (message: Message, at: number): boolean =>
  message.fromMe === false &&
  !message.deletion.source &&
  !message.editOf &&
  !notices.has(message.contentType ?? '') &&
  kindOf(message) === 'normal' &&
  message.timestamp !== null &&
  at / 1000 - message.timestamp <= oldSeconds;

/** Decides when to notify. The sequences never carry message text. */
export class Notifier {
  private waiting = new Map<string, Arrival>();
  private since = 0;
  private sent = -Infinity;
  /** When each chat last had a message, until it is read here. */
  private readonly bursts = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    /** Whether the owner is looking at this chat. */
    private readonly watched: (jid: string) => boolean,
  ) {}

  add(arrival: Arrival): void {
    const { jid, jids, messages } = arrival;
    if (!messages.some(({ message, at }) => isNew(message, at))) return;
    if (this.watched(jid)) return;
    // The chat can have had the person's other JID as name.
    const last = Math.max(
      ...jids.map((name) => this.bursts.get(name) ?? -Infinity),
    );
    for (const name of jids) this.bursts.delete(name);
    this.bursts.set(jid, this.now());
    if (this.now() - last < quietMs) return;
    if (!this.waiting.size) this.since = this.now();
    for (const name of jids) this.waiting.delete(name);
    this.waiting.set(jid, arrival);
  }

  /** The sequence to write now, or an empty string. */
  take(): string {
    for (const jid of this.bursts.keys())
      if (this.watched(jid)) this.bursts.delete(jid);
    if (
      !this.waiting.size ||
      this.now() - this.since < gatherMs ||
      this.now() - this.sent < spacingMs
    )
      return '';
    const chats = [...this.waiting.values()].filter(
      ({ jid }) => !this.watched(jid),
    );
    this.waiting.clear();
    if (!chats.length) return '';
    this.sent = this.now();
    return chats.length === 1
      ? notification(chats[0]!.name, 'Nova mensagem')
      : notification(
          'WhatsApp',
          `${chats.length} conversas com mensagens novas`,
        );
  }
}
