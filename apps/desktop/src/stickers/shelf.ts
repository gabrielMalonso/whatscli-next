import { record } from '../json.ts';
import { list, number, text } from '../list/rows.ts';
import type { Wishes } from './favoring.ts';

export type ShelfName = 'favorites' | 'recent';
/** The tabs, in their order. */
export const shelfNames: readonly ShelfName[] = ['favorites', 'recent'];
/** As many as a panel shows, which is what the runtime gives at once. */
export const most = 200;

export type Sticker = {
  /** Names its file, also to send it. */
  readonly sha256: string;
  readonly animated: boolean;
  /** What its maker says that it shows. */
  readonly label: string | null;
  /** Whether it has a sound. When nobody knows, sending it says so. */
  readonly sound: boolean;
};

/** What the runtime knows of one list. */
export type Shelf = {
  /** The newest first. */
  readonly stickers: readonly Sticker[];
  /** Whether the runtime read all of the list. If not, nobody knows what is missing. */
  readonly known: boolean;
  /** Whether more can come by itself. */
  readonly coming: boolean;
  /** Some are in WhatsApp, and cannot be had here. */
  readonly missing: boolean;
  /** Why it is not whole, in a word of the runtime. */
  readonly reason: string | null;
};

const stickerOf = (value: unknown): Sticker[] => {
  const row = record(value);
  const sha256 = text(row?.sha256);
  return sha256 && /^[0-9a-f]{64}$/.test(sha256)
    ? [
        {
          sha256,
          animated: row!.animated === true,
          label: text(row!.label)?.trim() || null,
          sound: record(row!.sound) !== null,
        },
      ]
    : [];
};

/** An answer of `stickers`, or null when it is not one. */
export function shelfOf(answer: unknown): Shelf | null {
  const data = record(answer);
  if (typeof data?.known !== 'boolean') return null;
  // Null is "nobody knows", which `known` already says.
  if (data.items !== null && !Array.isArray(data.items)) return null;
  return {
    stickers: list(data.items).flatMap(stickerOf),
    known: data.known,
    coming: data.reading === true || (number(data.coming) ?? 0) > 0,
    missing: (number(data.unavailable) ?? 0) > 0,
    reason: text(data.reason),
  };
}

/**
 * The favorites as they are placed, the newest first, with what the person just asked for: one that
 * goes in is the first one, and one that goes out is not there. `others` are from the other list.
 */
export function arranged(
  { stickers }: Shelf,
  wishes: Wishes,
  others: readonly Sticker[],
): readonly Sticker[] {
  const known = [...stickers, ...others];
  const added = [...wishes].reverse().flatMap(([sha256, { value }]) => {
    const sticker = value && known.find((one) => one.sha256 === sha256);
    return sticker ? [sticker] : [];
  });
  return [...added, ...stickers.filter(({ sha256 }) => !wishes.has(sha256))];
}

/**
 * The same with what came later, in a list on screen. Those there stay where they are, also one that
 * is no longer a favorite, or a click could be for the one that took the place of another. Only what
 * is known of each is new: whether it has a sound can come after its picture.
 */
export function joined(
  before: readonly Sticker[],
  now: readonly Sticker[],
): readonly Sticker[] {
  const all = new Map(before.map((one) => [one.sha256, one]));
  // A key that is there already keeps its place.
  for (const one of now) all.set(one.sha256, one);
  return [...all.values()];
}

const reasons: Record<string, string> = {
  'not-connected': 'Sem conexão com o WhatsApp para ler as favoritas.',
  'read-failed': 'Não deu para ler as favoritas agora.',
  'not-keeping': 'Esta conta não está guardando arquivos.',
};

/** What a list says when it has nothing to show, or null while something may come. */
export function emptyWords(name: ShelfName, shelf: Shelf): string | null {
  if (name === 'recent') return 'As que você enviar ficam aqui';
  // Files that would come wait too, while something stops them.
  if (shelf.reason) return reasons[shelf.reason] ?? reasons['read-failed']!;
  if (shelf.coming) return null;
  if (!shelf.known) return 'Ainda não se sabe quais são as favoritas';
  return shelf.missing
    ? 'As favoritas não estão mais disponíveis aqui'
    : 'Nenhuma favorita';
}

/** What it says after the last one, when there are others. */
export function moreWords(shelf: Shelf): string | null {
  const { known, coming, missing, reason } = shelf;
  if (coming && !reason) return null;
  if (!known || coming) return 'Podem faltar algumas';
  return missing ? 'Algumas não estão disponíveis aqui' : null;
}

/** The one that a key goes to in a grid, or null when it goes out of it by the top. */
export function step(
  at: number,
  key: string,
  count: number,
  columns: number,
): number | null {
  const by = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowDown: columns,
    ArrowUp: -columns,
  }[key];
  if (by === undefined) return at;
  const to = at + by;
  if (to < 0) return key === 'ArrowUp' ? null : at;
  if (to < count) return to;
  // The last row can be shorter than the one above it.
  const lower = Math.floor(at / columns) < Math.floor((count - 1) / columns);
  return key === 'ArrowDown' && lower ? count - 1 : at;
}
