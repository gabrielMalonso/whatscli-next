export type Box = { left: number; top: number; width: number; height: number };

/**
 * How `all` looks when `seen`, the part of it that shows, stands exactly over a small picture of
 * the same: as large as needed to fill it, and cut where the small one is, with its corners. Around
 * the upper left corner of that part.
 */
export function placeOver(
  small: Box,
  radius: number,
  seen: Box,
  all: Box = seen,
): { transformOrigin: string; transform: string; clipPath: string } {
  const scale = Math.max(small.width / seen.width, small.height / seen.height);
  const x = small.left + (small.width - seen.width * scale) / 2 - seen.left;
  const y = small.top + (small.height - seen.height * scale) / 2 - seen.top;
  // In its own measures, before it is scaled.
  const side = (seen.width - small.width / scale) / 2;
  const above = (seen.height - small.height / scale) / 2;
  const left = seen.left - all.left;
  const top = seen.top - all.top;
  const right = all.width - left - seen.width;
  const bottom = all.height - top - seen.height;
  return {
    transformOrigin: `${left}px ${top}px`,
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
    clipPath: `inset(${top + above}px ${right + side}px ${bottom + above}px ${left + side}px round ${radius / scale}px)`,
  };
}

/** What of a box shows inside another. */
export function within(box: Box, around: Box): Box {
  const left = Math.max(box.left, around.left);
  const top = Math.max(box.top, around.top);
  return {
    left,
    top,
    width: Math.min(box.left + box.width, around.left + around.width) - left,
    height: Math.min(box.top + box.height, around.top + around.height) - top,
  };
}
