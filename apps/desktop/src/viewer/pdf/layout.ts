export type Size = { width: number; height: number };
/** A point of the document: a page, and how much of it, from 0 to 1, is before the point. */
export type Place = { page: number; across: number; down: number };

/** Two pages with nothing between them would look like one. */
export type Room = Size & { gap: number };

/** Where each page is, one below the other and in the middle, in px from the first one. */
export class Layout {
  readonly sizes: readonly Size[];
  readonly width: number;
  readonly height: number;
  private readonly tops: number[] = [];

  constructor(sizes: readonly Size[], room: Room) {
    this.sizes = sizes;
    let top = 0;
    let widest = room.width;
    for (const { width, height } of sizes) {
      this.tops.push(top);
      top += height + room.gap;
      widest = Math.max(widest, width);
    }
    this.width = widest;
    this.height = Math.max(0, top - room.gap);
  }

  boxOf(page: number): Size & { left: number; top: number } {
    const size = this.sizes[page]!;
    return {
      ...size,
      left: (this.width - size.width) / 2,
      top: this.tops[page]!,
    };
  }

  /** The page at a height, or the one before the gap that is there. */
  at(y: number): number {
    let from = 0;
    let to = this.tops.length - 1;
    while (from < to) {
      const middle = Math.ceil((from + to) / 2);
      if (this.tops[middle]! <= y) from = middle;
      else to = middle - 1;
    }
    return from;
  }

  /** The one being read: the first with half of it, or half of the view, on screen. */
  readAt(top: number, view: number): number {
    // Its last page can be too short to ever get to the top.
    if (top > 0 && top + view >= this.height - 1) return this.tops.length - 1;
    const page = this.at(top);
    const { top: start, height } = this.boxOf(page);
    const seen = start + height - top;
    return seen < Math.min(height, view) / 2 && page < this.tops.length - 1
      ? page + 1
      : page;
  }

  placeOf(x: number, y: number): Place {
    const page = this.at(y);
    const { left, top, width, height } = this.boxOf(page);
    return { page, across: (x - left) / width, down: (y - top) / height };
  }

  pointOf({ page, across, down }: Place): { x: number; y: number } {
    const { left, top, width, height } = this.boxOf(page);
    return { x: left + across * width, y: top + down * height };
  }
}

/** `start` is the size it opens with: its own, or less when the window is narrower. */
export type Fit = 'start' | 'width' | 'page' | number;

/** What WebKit can still place, in px, with room to spare. */
const longest = 2 ** 24;

/** How large the pages are drawn. 1 is the size of the paper. */
export function scaleOf(fit: Fit, sizes: readonly Size[], room: Room): number {
  let width = 1;
  let height = 1;
  let all = 1;
  for (const size of sizes) {
    width = Math.max(width, size.width);
    height = Math.max(height, size.height);
    all += size.height;
  }
  const wide = room.width / width;
  const whole = Math.min(wide, room.height / height);
  const wanted =
    fit === 'start'
      ? Math.min(1, wide)
      : fit === 'width'
        ? wide
        : fit === 'page'
          ? whole
          : // Whatever fits can also be got to by steps.
            Math.min(Math.max(5, wide), Math.max(Math.min(0.25, whole), fit));
  return Math.min(wanted, longest / all);
}

/** As large as it can be inside a box. */
export function inside({ width, height }: Size, box: Size): Size {
  const scale = Math.min(box.width / width, box.height / height);
  return { width: width * scale, height: height * scale };
}

/** The most pixels of one canvas, each with four bytes, and of one of its sides. */
const mostPixels = 2 ** 24;
const longestSide = 2 ** 14;
/** What to multiply the size of a page by, so that its canvas is sharp and never too large. */
export function sharpness({ width, height }: Size, density: number): number {
  return Math.min(
    density,
    Math.sqrt(mostPixels / (width * height)),
    longestSide / Math.max(width, height),
  );
}
