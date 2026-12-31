import { isRecorded } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import { newKey } from '../actions/key.ts';
import { unsure } from '../actions/refusals.ts';
import type { Call } from '../bridge.ts';
import { writable } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import { record } from '../json.ts';
import { requestOf } from '../media/files.ts';

/**
 * What the person wants of a sticker, until the runtime says so too, and where on the screen they
 * asked for it: the key of a message, or a name of the place.
 */
type Wish = { readonly value: boolean; readonly at: string };
/** By the SHA-256 of the sticker, the last one asked for at the end. */
export type Wishes = ReadonlyMap<string, Wish>;
/** What a heart shows. It is `lit` where the person just asked for it. */
export type Look = 'off' | 'on' | 'lit';

/** Reads again what shows favorites, or that one is or is not among them now. */
type Watcher = (sha256: string, value: boolean) => Promise<unknown>;

/** What a heart does, in words that never mix with those of the star of a message. */
export const heartWords = (on: boolean, name = 'figurinha'): string =>
  on ? `Tirar ${name} das favoritas` : `Adicionar ${name} às favoritas`;

/** In a set, until what it returns is called. */
const joining =
  <One>(all: Set<One>) =>
  (one: One) => {
    all.add(one);
    return () => void all.delete(one);
  };

/**
 * Puts stickers of one account among the favorites of WhatsApp, and takes them out. A heart shows
 * it at once, before the runtime says anything (decision of the owner, 2026-12-29), and goes back,
 * with a notice, when it did not happen or nobody knows. Each click is asked once, with a key of
 * its own; of one sticker, one at a time, and only the last of those that wait.
 */
export function newFavoring(account: string, doing: Doing, call: Call) {
  let wishes: Wishes = new Map();
  let learning = false;
  const running = new Set<string>();
  const watchers = new Set<Watcher>();
  const listeners = new Set<() => void>();

  const show = (sha256: string, wish?: Wish): void => {
    const now = new Map(wishes);
    now.delete(sha256);
    if (wish) now.set(sha256, wish);
    wishes = now;
    for (const listener of listeners) listener();
  };

  const run = async (
    sha256: string,
    message: Message | null,
  ): Promise<void> => {
    running.add(sha256);
    doing.hold(true);
    for (let wish; (wish = wishes.get(sha256));) {
      const { value } = wish;
      const verb = heartWords(!value).toLowerCase();
      const unconfirmed = unsure(verb);
      let refused = false;
      const answer = await doing.ask(
        {
          command: 'favorite-sticker',
          key: newKey(),
          value,
          ...(message ? selected(message) : { sticker: sha256 }),
        },
        verb,
        unconfirmed,
        () => {
          refused = true;
          return '';
        },
      );
      const last = wishes.get(sha256)!;
      const changed = last.value !== value;
      if (answer && isRecorded(answer)) {
        if (changed) continue;
        await Promise.allSettled(
          [...watchers].map((watcher) => watcher(sha256, value)),
        );
        if (wishes.get(sha256) !== last) continue;
      } else {
        if (answer) doing.warn(unconfirmed);
        // After a refusal it still is as the person wants it by now.
        if (changed && !refused) continue;
        // Said of what did not happen, with its "Desfazer".
        if (!changed) outdate(sha256);
      }
      show(sha256);
    }
    running.delete(sha256);
    doing.hold(false);
  };

  const outdate = (sha256: string): void =>
    doing.outdate(({ what, ids }) => what === 'sticker' && ids[0] === sha256);

  /**
   * Of a message, or else of the panel, which names it only by its hash. Taking one out can be
   * undone for a moment.
   */
  const set = (
    sha256: string,
    value: boolean,
    message: Message | null = null,
  ): void => {
    outdate(sha256);
    if (!value)
      doing.confirm('Figurinha tirada das favoritas', {
        about: { what: 'sticker', ids: [sha256] },
        undo: () => set(sha256, true, message),
      });
    show(sha256, { value, at: message?.key ?? panel });
    if (!running.has(sha256)) void run(sha256, message);
  };

  return {
    set,
    subscribe: joining(listeners),
    /** The same map until something changes. */
    snapshot: () => wishes,
    /** While something that shows favorites is on screen. */
    watch: joining(watchers),
    /** Asks for the favorites once: it is what makes the runtime read them from WhatsApp. */
    learn: (): void => {
      if (learning) return;
      learning = true;
      call(account, {
        command: 'stickers',
        list: 'favorites',
        limit: 1,
      }).then(
        // Not connected to WhatsApp yet, it reads nothing.
        (answer) => (learning = record(answer)?.reason !== 'not-connected'),
        () => (learning = false),
      );
    },
  };
}
export type Favoring = ReturnType<typeof newFavoring>;

/** Where the panel says that a heart was pressed. */
export const panel = 'panel';

/** The message, exactly as the runtime stores it. */
const selected = (message: Message) => {
  const { jid, messageId, ...target } = requestOf(message);
  return { jid, target: { id: messageId, ...target } };
};

/** What the heart of a sticker shows there, when the runtime says that. */
export function lookOf(
  wishes: Wishes,
  sha256: string,
  at: string,
  favorite: boolean,
): Look {
  const wish = wishes.get(sha256);
  if (!(wish?.value ?? favorite)) return 'off';
  return wish?.at === at ? 'lit' : 'on';
}

/** The same for a message, or null for one without a sticker that can be a favorite. */
export function lookIn(wishes: Wishes, message: Message): Look | null {
  const sticker = message.media?.sticker;
  return sticker &&
    writable(message.jid) &&
    message.id !== null &&
    !message.deletion
    ? // Null is that nobody knows: to add one that is there already does no harm.
      lookOf(wishes, sticker.sha256, message.key, sticker.favorite === true)
    : null;
}
