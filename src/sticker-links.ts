import { proto } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import type { FavoriteSticker } from './app-state.js';
import { KEPT } from './favorite-file.js';
import { declaredHash } from './media-facts.js';
import { stickerLinks } from './sent-stickers.js';
import { STICKER_MIME } from './sticker.js';
import { soundFrom } from './sticker-sound.js';
import { noteSound } from './sticker-sounds.js';
import type { Store } from './store.js';

const MINUTE = 60_000;
/** In one request to the phone, and how long its answer is waited for. */
const BATCH = 5;
const WAIT_MS = 2 * MINUTE;
/** Before the next request: after one that brought something, and after one that did not. */
const REST_MS = MINUTE;
const LONG_REST_MS = 60 * MINUTE;

const { UPLOAD_STICKER } = proto.Message.PeerDataOperationRequestType;
const { ResultType } = proto.MediaRetryNotification;

type Link = FavoriteSticker['link'];
type Phone = Pick<WASocket, 'sendPeerDataOperationMessage'>;
/** When the phone may be asked again, and whether it left the requests since then without an answer. */
type Rest = { until: number; silent: boolean; since: number };
/** `part`: not of every sticker. `not-sent`: the SDK refused the request, which may have left. */
type Answered = 'yes' | 'part' | 'no' | 'not-sent';
type Answer = {
  id: string | null | undefined;
  results: proto.Message.PeerDataOperationRequestResponseMessage.IPeerDataOperationResult[];
  found: number;
};
type Waiting = {
  id?: string;
  hashes: string[];
  left: number;
  found: number;
  /** How many times the phone gave each result, by WhatsApp's name for it. */
  results: Record<string, number>;
  early: Answer[];
  until: number;
};

/** Raise it when the request takes another form: every sticker may then be asked for once more. */
const FORM = 1;
/** For what the phone is asked: the form of the request, the link that the account has, and whether only the sound is missing. */
const ASKED_FOR = `'${FORM} ' || COALESCE(json_extract(favorite_stickers.link,'$.directPath'),'')
  || CASE WHEN state='stored' THEN ' sound' ELSE '' END`;
/** One without a file, which no known link gave. */
const MISSING = `favorite=1 AND state='unavailable' AND NOT ${KEPT}`;
const OF_IT = 'favorite_sticker_links.sha256=favorite_stickers.sha256';
/** The phone gave it with a sound, and nothing says which. */
const UNNAMED = `(json_type(given,'$.sound')='object' AND json_extract(given,'$.sound.sha256') IS NULL
  AND json_type(favorite_stickers.link,'$.sound') IS NOT 'object')`;
/** One whose picture is here, and whose sound no known link gave or nobody told where it is. */
const MUTE = `favorite=1 AND state='stored' AND (
  sha256 IN (SELECT sticker FROM sticker_sounds WHERE state='gone')
  OR EXISTS (SELECT 1 FROM favorite_sticker_links WHERE ${OF_IT} AND ${UNNAMED}))`;
/** No link that is known works, and the phone was not asked since the account got the one it has. */
const ASKABLE = `((${MISSING} AND EXISTS (SELECT 1 FROM favorite_sticker_links
  WHERE ${OF_IT} AND spent=1 AND asked_for IS NOT ${ASKED_FOR}))
  OR (${MUTE} AND NOT EXISTS (SELECT 1 FROM favorite_sticker_links
  WHERE ${OF_IT} AND asked_for IS ${ASKED_FOR})))`;
/** One that the phone was asked for since a time, without the file yet. */
const ASKED = `(${MISSING} OR ${MUTE}) AND EXISTS (SELECT 1 FROM favorite_sticker_links
  WHERE ${OF_IT} AND asked_at>=?)`;

const answerOf = ({ key, message }: WAMessage) => {
  const answer =
    message?.protocolMessage?.peerDataOperationRequestResponseMessage;
  // Only another device of the account speaks for its phone.
  return key.fromMe &&
    answer &&
    (answer.peerDataOperationRequestType ?? UPLOAD_STICKER) === UPLOAD_STICKER
    ? answer
    : undefined;
};

/** Whether this is the phone's answer about stickers, which is no message of a conversation. */
export const isStickerAnswer = (message: WAMessage): boolean =>
  answerOf(message) !== undefined;

/**
 * Where the file of a favorite sticker may still be: by the link of the account, by the one of
 * a message stored here, or by a new one, which only the phone can give. The phone is asked
 * once for each link that the account has, and never again because it did not answer.
 */
export class StickerLinks {
  private waiting: Waiting | undefined;

  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly phone: () => Phone,
    private readonly ending: AbortSignal,
    /** Something changed that a client may show, in totals alone. */
    private readonly changed: (more: object) => void,
  ) {}

  /** Those given up by a build that knew one link alone are looked for again. */
  resume(): void {
    this.store.db.exec(
      `UPDATE favorite_stickers SET state='queued',attempts=0,next_at=0 WHERE favorite=1 AND state='unavailable'
        AND sha256 NOT IN (SELECT sha256 FROM favorite_sticker_links)`,
    );
    this.resumeProven();
    if (this.store.get('favorite-stickers', 'with-sound')) return;
    // An older build put aside those with a sound, and did not keep where the sound was.
    const mute = `SELECT sha256 FROM favorite_stickers WHERE favorite=1 AND state='unsupported'
      AND json_extract(link,'$.mimetype')='${STICKER_MIME}' AND NOT json_extract(link,'$.other')`;
    this.store.transaction(() => {
      this.store.db.exec(
        `UPDATE favorite_sticker_links SET asked_for=NULL,
            given=json_set(given,'$.sound',json('{"sha256":null,"directPath":null,"mediaKey":null,"mimetype":null,"seconds":null}'))
          WHERE sha256 IN (${mute});
        UPDATE favorite_stickers SET state='queued',attempts=0,next_at=0 WHERE sha256 IN (${mute})`,
      );
      this.store.set('favorite-stickers', 'with-sound', true);
    });
  }

  /**
   * An older build refused the right file when its hash was not the name of the favorite. Every
   * link is tried once more, and what the phone was asked for stays as it is.
   */
  private resumeProven(): void {
    if (this.store.get('favorite-stickers', 'by-record')) return;
    const linked = `json_extract(link,'$.directPath') IS NOT NULL AND json_extract(link,'$.mediaKey') IS NOT NULL
      AND json_extract(link,'$.fileEncSha256') IS NOT NULL`;
    this.store.transaction(() => {
      this.store.db.exec(
        `UPDATE favorite_sticker_links SET tried='[]' WHERE sha256 IN
          (SELECT sha256 FROM favorite_stickers WHERE state<>'stored' AND ${linked});
        UPDATE favorite_stickers SET state='queued',attempts=0,next_at=0
          WHERE favorite=1 AND state='unavailable' AND ${linked}`,
      );
      this.store.set('favorite-stickers', 'by-record', true);
    });
  }

  /** The next link to try, another one after each failure, or nothing when all were given up. */
  next(sha256: string, recorded: Link, failures = 0): Link | undefined {
    const row = this.store.db
      .prepare('SELECT tried,given FROM favorite_sticker_links WHERE sha256=?')
      .get(sha256);
    const tried = JSON.parse(String(row?.tried ?? '[]')) as string[];
    const isNew = ({ directPath, mediaKey }: Link) =>
      Boolean(directPath && mediaKey && !tried.includes(directPath));
    const given = row?.given ? [JSON.parse(String(row.given)) as Link] : [];
    const first = [...given, recorded].filter(isNew);
    // The messages are searched only when those are not enough.
    if (first.length && !failures) return first[0];
    const all = [...first, ...stickerLinks(this.store, sha256).filter(isNew)];
    return all[failures % all.length];
  }

  /** WhatsApp has nothing under this link, or something else. */
  refused(sha256: string, { directPath }: Link): void {
    this.note(sha256);
    this.store.db
      .prepare(
        `UPDATE favorite_sticker_links SET tried=json_insert(tried,'$[#]',?) WHERE sha256=?`,
      )
      .run(directPath, sha256);
  }

  /** Every link went on failing. */
  failed(sha256: string, recorded: Link): void {
    let link: Link | undefined;
    while ((link = this.next(sha256, recorded))) this.refused(sha256, link);
  }

  /** It was given up; `spent` when every link was refused, so that the phone may be asked. */
  gaveUp(sha256: string, spent: boolean): void {
    this.note(sha256);
    this.store.db
      .prepare('UPDATE favorite_sticker_links SET spent=? WHERE sha256=?')
      .run(Number(spent), sha256);
  }

  /** Those that the phone may still bring. */
  coming(): number {
    return this.count(
      `${MISSING} AND (${ASKABLE} OR sha256 IN (SELECT value FROM json_each(?)))`,
      JSON.stringify(this.waiting?.hashes ?? []),
    );
  }

  /** The phone left the last request without an answer, and something still depends on it. */
  silent(): boolean {
    // While one is waited for, nobody knows yet.
    const { silent, since } = this.rest;
    if (this.waiting || !silent) return false;
    return this.count(`${ASKABLE} OR (${ASKED})`, since) > 0;
  }

  /**
   * Asks the phone for a few, one request at a time. Says how long until there is more to do: 0
   * when a message brought another link meanwhile, which is tried first.
   */
  ask(): number | undefined {
    const now = this.now();
    if (this.waiting) {
      const left = this.waiting.until - now;
      // More than the whole wait: the clock was set back.
      if (left > 0 && left <= WAIT_MS) return left;
      this.end(this.waiting.left < this.waiting.hashes.length ? 'part' : 'no');
    }
    const rows = this.store.db
      .prepare(
        `SELECT sha256,link,state FROM favorite_stickers WHERE ${ASKABLE} ORDER BY changed_at DESC, sha256 LIMIT ${BATCH}`,
      )
      .all();
    if (!rows.length) return undefined;
    const left = this.rest.until - now;
    if (left > 0 && left <= LONG_REST_MS) return left;
    const hashes = rows.map(({ sha256 }) => String(sha256));
    const linked = rows.filter(
      ({ sha256, link, state }) =>
        state !== 'stored' &&
        this.next(String(sha256), JSON.parse(String(link)) as Link) !==
          undefined,
    );
    if (linked.length) {
      for (const { sha256 } of linked)
        this.store.db
          .prepare(
            `UPDATE favorite_stickers SET state='queued',attempts=0,next_at=0 WHERE sha256=?`,
          )
          .run(sha256!);
      return 0;
    }
    // Before it leaves: a stop in the middle neither asks twice nor skips the rest.
    this.store.transaction(() => {
      const note = this.store.db.prepare(
        `UPDATE favorite_sticker_links SET asked_at=?1,asked_for=(SELECT ${ASKED_FOR}
          FROM favorite_stickers WHERE sha256=?2) WHERE sha256=?2`,
      );
      for (const sha256 of hashes) {
        this.note(sha256);
        note.run(now, sha256);
      }
      const { silent, since } = this.rest;
      this.rest = {
        until: now + LONG_REST_MS,
        silent: true,
        since: silent ? since : now,
      };
    });
    const waiting: Waiting = {
      hashes,
      left: hashes.length,
      found: 0,
      results: {},
      early: [],
      until: now + WAIT_MS,
    };
    this.waiting = waiting;
    // Not waited for: a connection that ends could hold it, and the shutdown with it.
    void this.send(hashes)
      .then(
        (id) => {
          waiting.id = id;
          for (const early of waiting.early) this.tally(early);
        },
        () => {
          if (this.waiting !== waiting || this.ending.aborted) return;
          this.end('not-sent');
          for (const early of waiting.early) this.tally(early);
        },
      )
      // The disk refused the totals; what was asked for is already noted.
      .catch(() => {});
    return WAIT_MS;
  }

  /** What the phone answered, also after its time. Runs inside the caller's transaction. */
  answered(message: WAMessage): void {
    const answer = answerOf(message);
    if (!answer) return;
    const results = answer.peerDataOperationResult ?? [];
    const found = results.filter(
      ({ stickerMessage }) => stickerMessage && this.give(stickerMessage),
    ).length;
    const early = { id: answer.stanzaId, results, found };
    // Whether it is of this request is known once the SDK tells its ID.
    if (this.waiting && !this.waiting.id) this.waiting.early.push(early);
    else this.tally(early);
    this.changed({});
  }

  private tally({ id, results, found }: Answer): void {
    const { waiting } = this;
    if (waiting && waiting.id === id) {
      waiting.found += found;
      waiting.left -= results.length;
      for (const { mediaUploadResult } of results) {
        const name = ResultType[mediaUploadResult ?? -1] ?? 'none';
        waiting.results[name] = (waiting.results[name] ?? 0) + 1;
      }
      if (waiting.left <= 0 || !results.length)
        this.end(waiting.left > 0 ? 'part' : 'yes');
      return;
    }
    // The phone is back.
    if (!waiting)
      this.rest = { until: this.now() + REST_MS, silent: false, since: 0 };
    this.changed({ phone: { late: true, found } });
  }

  private async send(hashes: string[]): Promise<string> {
    return this.phone().sendPeerDataOperationMessage({
      peerDataOperationRequestType: UPLOAD_STICKER,
      requestStickerReupload: hashes.map((sha256) => ({
        fileSha256: Buffer.from(sha256, 'hex').toString('base64'),
      })),
    });
  }

  /** A new link of one that was asked for. Its file is checked by its hash once it comes. */
  private give(sticker: proto.Message.IStickerMessage): boolean {
    const sha256 = declaredHash(sticker);
    const { directPath, mediaKey, mimetype } = sticker;
    if (!sha256 || !directPath || !mediaKey?.length) return false;
    const link: Link = {
      directPath,
      mediaKey: Buffer.from(mediaKey).toString('base64'),
      fileEncSha256: null,
      mimetype: STICKER_MIME,
      width: sticker.width || null,
      height: sticker.height || null,
      other: false,
      sound: sticker.audioMessage ? soundFrom(sticker.audioMessage) : null,
    };
    const { changes } = this.store.db
      .prepare(
        'UPDATE favorite_sticker_links SET given=? WHERE sha256=? AND asked_at IS NOT NULL',
      )
      .run(JSON.stringify(link), sha256);
    if (!changes) return false;
    const row = this.store.db
      .prepare('SELECT favorite,state FROM favorite_stickers WHERE sha256=?')
      .get(sha256);
    if (row?.favorite === 1 && row.state !== 'deleted')
      noteSound(this.store, link.sound, true);
    const usable =
      (!mimetype || mimetype === STICKER_MIME) && !sticker.isLottie;
    this.store.db
      .prepare(
        `UPDATE favorite_stickers SET state=?,attempts=0,next_at=0 WHERE sha256=? AND favorite=1 AND state='unavailable'`,
      )
      .run(usable ? 'queued' : 'unsupported', sha256);
    return true;
  }

  private end(answered: Answered): void {
    const { hashes, found, results } = this.waiting!;
    this.waiting = undefined;
    this.rest = {
      ...this.rest,
      until: this.now() + (found ? REST_MS : LONG_REST_MS),
      silent: answered === 'no' || answered === 'not-sent',
    };
    this.changed({ phone: { asked: hashes.length, found, answered, results } });
  }

  private get rest(): Rest {
    return (
      this.store.get<Rest>('favorite-stickers', 'phone') ?? {
        until: 0,
        silent: false,
        since: 0,
      }
    );
  }

  private set rest(rest: Rest) {
    this.store.set('favorite-stickers', 'phone', rest);
  }

  private note(sha256: string): void {
    this.store.db
      .prepare(
        'INSERT OR IGNORE INTO favorite_sticker_links(sha256) VALUES (?)',
      )
      .run(sha256);
  }

  private count(where: string, ...values: (string | number)[]): number {
    return Number(
      this.store.db
        .prepare(
          `SELECT count(*) AS count FROM favorite_stickers WHERE ${where}`,
        )
        .get(...values)!.count,
    );
  }
}
