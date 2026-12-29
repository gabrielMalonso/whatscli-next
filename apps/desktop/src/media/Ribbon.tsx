import { useId, useLayoutEffect, useRef } from 'react';
import { ribbon } from './shape.ts';
import { Wave } from './wave.ts';
import type { Now } from './wave.ts';

/**
 * How loud an audio is along its length, as one shape. The part that was heard has another color.
 * `Wave` draws it, so React says neither its shape nor how far it is.
 */
export function Ribbon({
  levels,
  part = 0,
  playing,
}: {
  levels: readonly number[];
  /** How much was heard, from 0 to 1. */
  part?: number;
  /** Null while it does not play. Without it, it is only a picture. */
  playing?: Now | null;
}) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const wave = useRef<Wave>(null);
  const answers = playing !== undefined;
  useLayoutEffect(() => {
    const drawn = new Wave(svg.current!);
    wave.current = drawn;
    const track = svg.current!.parentElement!;
    const follow = ({ clientX }: PointerEvent) => {
      const { left, width } = track.getBoundingClientRect();
      drawn.point(Math.min(1, Math.max(0, (clientX - left) / width)));
    };
    const leave = () => drawn.point(null);
    if (answers) {
      track.addEventListener('pointermove', follow);
      track.addEventListener('pointerleave', leave);
    }
    return () => {
      drawn.stop();
      track.removeEventListener('pointermove', follow);
      track.removeEventListener('pointerleave', leave);
    };
  }, [answers]);
  useLayoutEffect(
    () => wave.current!.show(levels, part, playing ?? null),
    [levels, part, playing],
  );
  return (
    <svg
      ref={svg}
      className="ribbon"
      viewBox={`0 0 ${ribbon.width} ${ribbon.height}`}
      preserveAspectRatio="none"
      aria-hidden
    >
      <linearGradient
        id={id}
        gradientUnits="userSpaceOnUse"
        x1="0"
        x2={ribbon.width}
      >
        <stop className="played" />
        <stop />
      </linearGradient>
      <path fill={`url(#${id})`} />
    </svg>
  );
}
