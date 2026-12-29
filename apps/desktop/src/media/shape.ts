/** The drawing of an audio, in its own measures: it is stretched to its place. */
export const ribbon = { width: 200, height: 36 };
const middle = ribbon.height / 2;
/** Its thickness from the middle: of silence, and of what is loudest, without the lens. */
const least = 1;
const loudest = 13;
/** What is low gets lower, so a pause is seen among words. */
const contrast = 1.5;
/** Without levels, as in a song: the same all along, because nobody knows what is in it. */
const calm = 0.25;
const steps = 96;

type Point = readonly [x: number, y: number];

const write = (value: number): string => value.toFixed(2);

/** A line that passes near these points, without corners. */
function smooth(points: readonly Point[]): string {
  const curves = points.slice(1, -1).map(([x, y], index) => {
    const [nextX, nextY] = points[index + 2]!;
    return `Q${write(x)} ${write(y)} ${write((x + nextX) / 2)} ${write((y + nextY) / 2)}`;
  });
  const end = points.at(-1)!;
  return `${write(points[0]![0])} ${write(points[0]![1])}${curves.join('')}L${write(end[0])} ${write(end[1])}`;
}

/** The level at this part of the audio, between the two nearest ones. */
function levelAt(levels: readonly number[], part: number): number {
  const place = Math.min(1, Math.max(0, part)) * (levels.length - 1);
  const before = Math.floor(place);
  const far = place - before;
  const eased = far * far * (3 - 2 * far);
  const level = levels[before]!;
  return level + ((levels[before + 1] ?? level) - level) * eased;
}

/** How much higher it is at this part of the audio, which has this level. */
export type Lens = (part: number, level: number) => number;

/** One closed shape, the same above and below the middle, thin at both ends. */
export function shapeOf(levels: readonly number[], lens?: Lens): string {
  const upper = Array.from({ length: steps + 1 }, (_, step): Point => {
    const part = step / steps;
    const near = (by: number) => levelAt(levels, part + by);
    const level = levels.length
      ? (2 * near(0) + near(-0.009) + near(0.009)) / 4
      : calm;
    const end = Math.min(1, step / 2, (steps - step) / 2);
    const high =
      least +
      end * (level ** contrast * loudest + (lens ? lens(part, level) : 0));
    return [part * ribbon.width, middle - Math.min(high, middle)];
  });
  const lower = upper.map(([x, y]): Point => [x, ribbon.height - y]).reverse();
  return `M${smooth(upper)}L${smooth(lower)}Z`;
}
