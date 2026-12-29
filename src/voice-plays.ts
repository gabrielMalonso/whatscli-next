import {
  getAllBinaryNodeChildren,
  isJidGroup,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
} from 'baileys';
import type { BinaryNode, WAMessage, WAMessageKey } from 'baileys';
import { chatKind } from './identity.js';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';
import type { StoreRecords } from './store-types.js';

const { PLAYED, READ } = proto.WebMessageInfo.Status;

type Source = Pick<StoreRecords, 'statement' | 'get' | 'set' | 'event'> & {
  /** The JID, then the person's other one when proven. */
  halves(jid: string): string[];
  message(key: WAMessageKey): WAMessage | undefined;
};

/** `true` once played; until then, the watch under which it was known as not played. */
type Play = true | string;

/** What each `connection` entry of the journal has since builds keep these receipts. */
export const FOLLOWS_PLAYS = { followsPlays: true } as const;

const isVoice = ({ key, message }: WAMessage): boolean =>
  key.fromMe === false &&
  normalizeMessageContent(message)?.audioMessage?.ptt === true;

/**
 * Whether the account played the voice messages it received. The SDK drops the
 * receipt `played-self`, and in a group makes `played` a read, so both are read
 * from the socket's own stanza. See docs/internals/read-unread.md.
 */
export class VoicePlays {
  /** The linked device, which the runtime tells. */
  device: () => string | undefined = () => undefined;
  private olderBuild: number | undefined;

  constructor(private readonly store: Source) {}

  /**
   * What makes "no receipt came" worth something: the same linked device, and
   * no older build, which would have dropped one, connected since.
   */
  private watch(): string | undefined {
    const device = this.device();
    if (!device) return undefined;
    this.olderBuild ??= Number(
      this.store
        .statement(
          `SELECT MAX(sequence) AS last FROM events
            WHERE kind='connection' AND json_extract(json,'$.followsPlays') IS NULL`,
        )
        .get()?.last ?? 0,
    );
    return `${this.olderBuild} ${device}`;
  }

  /** A `played` or `played-self` receipt; only one from a device of the account says anything here. */
  receipt({ attrs, content }: BinaryNode, me: Account): void {
    const { from, participant, recipient, id } = attrs;
    if (!from || !id) return;
    if (!ownJids(me).includes(jidNormalizedUser(participant ?? from))) return;
    const chat = isJidGroup(from) ? from : jidNormalizedUser(recipient);
    if (!chat) return;
    const items = Array.isArray(content) ? content : [];
    const ids = items.flatMap((list) =>
      getAllBinaryNodeChildren(list).flatMap(({ attrs }) => attrs.id ?? []),
    );
    // It can come before its message, and again.
    const played = [...new Set([id, ...ids])].filter(
      (one) => !this.of(chat, one).includes(true),
    );
    if (!played.length) return;
    // Under both JIDs: a pair no longer proven cannot take it back.
    for (const half of this.store.halves(chat))
      for (const one of played) this.save(half, one, true);
    this.store.event(
      'messages.update',
      played.map((one) => ({
        key: { remoteJid: chat, id: one, fromMe: false },
        status: PLAYED,
      })),
    );
  }

  /** Before a message the server delivered is stored. One stored earlier may have been played unseen. */
  arrived(message: WAMessage): void {
    const { key } = message;
    if (!key.remoteJid || !isVoice(message)) return;
    const stored = this.store
      .halves(key.remoteJid)
      .some((remoteJid) => this.store.message({ ...key, remoteJid })?.message);
    if (!stored) this.notPlayed(message);
  }

  /** The phone's own answer: `READ` is a voice message not played yet. */
  fromHistory(message: WAMessage): void {
    if (message.status === READ && isVoice(message)) this.notPlayed(message);
  }

  /** Undefined when it is not known, or is not a received voice message. */
  heard(message: WAMessage): boolean | undefined {
    const { remoteJid: jid, id } = message.key;
    if (!jid || !id || !isVoice(message)) return undefined;
    if (message.status === PLAYED) return true;
    const plays = this.of(jid, id);
    if (plays.includes(true)) return true;
    return plays.some((watch) => watch === this.watch()) ? false : undefined;
  }

  private notPlayed({ key: { remoteJid: jid, id } }: WAMessage): void {
    if (!jid || !id || !['direct', 'group'].includes(chatKind(jid))) return;
    const watch = this.watch();
    if (watch && !this.of(jid, id).includes(true)) this.save(jid, id, watch);
  }

  /** A receipt can come under the person's other JID. */
  private of(jid: string, id: string): Play[] {
    return this.store
      .halves(jid)
      .flatMap(
        (half) => this.store.get<Play>('voice-play', `${half} ${id}`) ?? [],
      );
  }

  private save(jid: string, id: string, play: Play): void {
    this.store.set('voice-play', `${jid} ${id}`, play);
  }
}
