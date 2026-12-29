import type { RefObject } from 'react';
import type { Layout } from './window.ts';

export type Spot = { top: number; height: number };
export type Spots = ReadonlyMap<string, Spot>;
export type Way = {
  /** How far from its new place it starts. A row counts from its block, which can move too. */
  by: number;
  /** It was not there: it only shows. A block that a row slides to is there at once. */
  comes: boolean;
};

/**
 * Whether chats changed places. More of them at the end is the list being read, and another
 * height is a preview that came: the person scrolls then, and nothing should slide by itself.
 */
export function reordered(before: Layout, after: Layout): boolean {
  // Until each account answers, its chats come between those of the others.
  if (before.keys.includes('note:chats')) return false;
  const [old, now] = [before, after].map(({ keys }) =>
    keys.filter((key) => !key.startsWith('note:')),
  ) as [string[], string[]];
  return old.some((key, index) => key !== now[index]);
}

/** From where to where each thing on screen goes. `blockOf` is null for what is in none. */
export function ways(
  was: Spots,
  now: Spots,
  blockOf: (key: string) => string | null,
  knew: (key: string) => boolean,
  view: number,
): Map<string, Way> {
  const from = (key: string): number => {
    const [old, spot] = [was.get(key), now.get(key)];
    const by = old && spot ? old.top - spot.top : 0;
    // From so far, nobody sees where it came from.
    return Math.abs(by) > view ? 0 : by;
  };
  const all = new Map<string, Way>();
  const taken = new Set(
    [...now.keys()].filter((key) => was.has(key)).map(blockOf),
  );
  for (const key of now.keys()) {
    const block = blockOf(key);
    all.set(key, {
      by: was.has(key) && block ? from(key) - from(block) : from(key),
      comes: !was.has(key) && !knew(key) && !taken.has(key),
    });
  }
  return all;
}

const spotOf = (element: Element): Spot => {
  const { top, height } = element.getBoundingClientRect();
  return { top, height };
};

type Gone = { picture: HTMLElement; spot: Spot; block: string | null };

/** Moves the rows of the list: only those that are drawn, and only when chats change places. */
export class Moves {
  private readonly box: RefObject<HTMLElement | null>;
  /** What was on screen before the document changed, also halfway to its place. */
  private was: Map<string, Spot> | null = null;
  private gone = new Map<string, Gone>();
  private knew: ReadonlySet<string> = new Set();
  /** How much of each one was seen: one that comes back goes on from there. */
  private seen = new Map<string, number>();
  /** What is fading where it was. */
  private readonly fading = new Map<string, HTMLElement>();
  private ends: (() => void)[] = [];

  constructor(box: RefObject<HTMLElement | null>) {
    this.box = box;
  }

  private get list(): HTMLElement {
    return this.box.current!;
  }

  private drawn(): [string, HTMLElement][] {
    const drawn = this.list.querySelectorAll<HTMLElement>('.all [data-key]');
    return [...drawn].map((element) => [element.dataset.key!, element]);
  }

  /** Before React changes the document. */
  look(before: Layout, after: Layout): void {
    this.was = null;
    if (!reordered(before, after)) return;
    this.was = new Map();
    this.gone.clear();
    this.seen.clear();
    this.knew = new Set(before.keys);
    const stay = new Set(after.keys);
    const view = this.list.getBoundingClientRect();
    for (const [key, element] of [...this.fading, ...this.drawn()]) {
      if (!element.isConnected) continue;
      const spot = spotOf(element);
      this.was.set(key, spot);
      this.seen.set(key, Number(getComputedStyle(element).opacity));
      const isRow = element.matches('.row');
      const inView =
        spot.top < view.bottom && spot.top + spot.height > view.top;
      if (isRow && !stay.has(key) && inView)
        this.gone.set(key, {
          picture: pictureOf(element),
          spot,
          block: element.parentElement!.dataset.key!,
        });
    }
  }

  /** Once the rows, and the scroll, are where they stay. */
  play(): void {
    const { was, gone, seen, knew } = this;
    if (!was) return;
    this.was = null;
    this.rest();
    const list = this.list;
    const { still, ...options } = this.pace();
    const drawn = new Map(this.drawn());
    const now = new Map([...drawn].map(([key, one]) => [key, spotOf(one)]));
    const blockOf = (key: string): string | null =>
      drawn.get(key)!.parentElement!.dataset.key ?? null;
    const all = ways(
      was,
      now,
      blockOf,
      (key) => knew.has(key),
      list.clientHeight,
    );
    const move = (element: HTMLElement, frames: Keyframe[]) => {
      const animation = element.animate(frames, options);
      // All of them end together.
      animation.onfinish = () => this.rest();
      this.ends.push(() => animation.cancel());
    };
    const set = (
      { style }: HTMLElement,
      name: 'overflow' | 'zIndex',
      value: string,
    ) => {
      style[name] = value;
      this.ends.push(() => (style[name] = ''));
    };
    for (const [key, { by, comes }] of all) {
      const element = drawn.get(key)!;
      const opacity = comes ? 0 : (seen.get(key) ?? 1);
      if (opacity < 1) move(element, [{ opacity }, {}]);
      this.fading.get(key)?.remove();
      this.fading.delete(key);
      if (still) continue;
      if (Math.abs(by) >= 1) {
        move(element, [{ transform: `translateY(${by}px)` }, {}]);
        // What comes up passes over what gives it room.
        if (by > 0 && blockOf(key)) set(element, 'zIndex', '1');
      }
      if (!element.matches('.block') || comes) continue;
      const rows = [...all].filter(
        ([row, way]) => blockOf(row) === key && Math.abs(way.by) >= 1,
      );
      const spot = now.get(key)!;
      const old = was.get(key)?.height ?? spot.height;
      if (!rows.length && old === spot.height) continue;
      // Rows that slide pass the edge of their block, which has its new size at once.
      set(element, 'overflow', 'visible');
      const outside = rows.some(([row, way]) => {
        const { top, height } = now.get(row)!;
        const start = top - spot.top + way.by;
        return start < -1 || start + height > Math.max(old, spot.height) + 1;
      });
      if (outside) {
        set(element, 'zIndex', '1');
        // Its new size would hide at once what is still under it.
        const none = 'transparent';
        move(element, [{ backgroundColor: none, borderColor: none }, {}]);
      } else {
        const round = getComputedStyle(element).borderRadius;
        move(element, [
          { clipPath: `inset(0 0 ${spot.height - old}px round ${round})` },
          { clipPath: `inset(0 round ${round})` },
        ]);
      }
    }
    for (const [key, one] of gone) this.fade(key, one, drawn, options);
  }

  /** Other chats take the place of these, as with a filter. */
  turn(): void {
    this.rest();
    for (const picture of this.fading.values()) picture.remove();
    this.fading.clear();
    const { still, far, ...options } = this.pace();
    this.list
      .querySelector('.all')!
      .animate(
        [
          { opacity: 0.3, transform: still ? 'none' : `translateY(${far})` },
          {},
        ],
        options,
      );
  }

  private pace() {
    const style = getComputedStyle(this.list);
    const said = style.getPropertyValue('--time-row');
    return {
      // The build can write it in seconds.
      duration: parseFloat(said) * (said.endsWith('ms') ? 1 : 1000),
      easing: style.getPropertyValue('--row-ease'),
      far: style.getPropertyValue('--far-row'),
      still: matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  }

  /** Everything in its place. */
  private rest(): void {
    for (const end of this.ends.splice(0)) end();
  }

  /** Under the rows that close its room. */
  private fade(
    key: string,
    { picture, spot, block }: Gone,
    drawn: ReadonlyMap<string, HTMLElement>,
    { duration }: { duration: number },
  ): void {
    const place =
      (block !== null && drawn.get(block)) ||
      this.list.querySelector<HTMLElement>('.all')!;
    const top = spot.top - spotOf(place).top - place.clientTop;
    Object.assign(picture.style, {
      top: `${top}px`,
      height: `${spot.height}px`,
    });
    this.fading.get(key)?.remove();
    this.fading.set(key, picture);
    place.append(picture);
    picture.animate([{ opacity: this.seen.get(key)! }, { opacity: 0 }], {
      duration: duration * 0.7,
      easing: 'ease-out',
    }).onfinish = () => {
      picture.remove();
      if (this.fading.get(key) === picture) this.fading.delete(key);
    };
  }
}

/** What a row looks like now, with its buttons if the mouse was on it. */
function pictureOf(row: HTMLElement): HTMLElement {
  const picture = document.createElement('div');
  const copy = row.cloneNode(true) as HTMLElement;
  picture.className = 'gone';
  picture.inert = true;
  picture.ariaHidden = 'true';
  for (const part of ['.acts', 'time']) {
    const [from, to] = [row, copy].map((one) =>
      one.querySelector<HTMLElement>(part),
    );
    if (!from || !to) continue;
    const { opacity, visibility } = getComputedStyle(from);
    Object.assign(to.style, { opacity, visibility, transition: 'none' });
  }
  copy.removeAttribute('id');
  delete copy.dataset.key;
  Object.assign(copy.style, { top: '0', margin: '0' });
  // The mouse is not on the picture.
  copy.style.setProperty('--under', getComputedStyle(row).backgroundColor);
  picture.append(copy);
  return picture;
}
