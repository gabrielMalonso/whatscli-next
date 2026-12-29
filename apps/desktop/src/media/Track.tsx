import type { PointerEvent, ReactNode } from 'react';
import { duration } from './look.ts';

/** The bars from one position to another, as one drawing. */
const draw = (levels: readonly number[], from: number, to: number): string =>
  levels
    .slice(from, to)
    .map((level, at) => {
      const half = 0.1 + level * 10;
      return `M${(from + at) * 4 + 2} ${12 - half}v${half * 2}`;
    })
    .join('');

/** How loud a recording is along its length. `done` bars were heard. */
const Bars = ({
  levels,
  done,
}: {
  levels: readonly number[];
  done: number;
}) => (
  <svg viewBox={`0 0 ${levels.length * 4} 24`} preserveAspectRatio="none">
    <path className="played" d={draw(levels, 0, done)} />
    <path d={draw(levels, done, levels.length)} />
  </svg>
);

/** More than the widest text box shows. */
const passing = 240;

/** The same while it is recorded: the bars keep their width, and the newest one is at the end. */
export function Passing({ levels }: { levels: readonly number[] }) {
  const last = levels.slice(-passing);
  const from = (last.length - passing) * 4;
  return (
    <svg
      viewBox={`${from} 0 ${passing * 4} 24`}
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden
    >
      <path d={draw(last, 0, last.length)} />
    </svg>
  );
}

/** The drawing of an audio, to go to another place in it. In seconds. */
export function Track({
  levels = [],
  children,
  time,
  length,
  disabled,
  onSeek,
  onStart = disabled ? undefined : onSeek,
}: {
  /** To draw it as bars. */
  levels?: readonly number[];
  /** Another drawing. */
  children?: ReactNode;
  time: number;
  length: number;
  /** For the slider, which the keyboard moves. */
  disabled: boolean;
  onSeek: (time: number) => void;
  /** The pointer goes down. Without it, that is one more place to go to. */
  onStart?: ((time: number) => void) | undefined;
}) {
  // The slider stops half its thumb before each end, so a click on it would miss.
  const placeOf = (event: PointerEvent<HTMLElement>): number => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const part = (event.clientX - left) / width;
    return Math.min(1, Math.max(0, part)) * length;
  };
  return (
    <div
      className="track"
      onPointerDown={(event) => {
        if (!onStart || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        onStart(placeOf(event));
      }}
      onPointerMove={(event) => {
        // Not a drag that only passes by, from the words of a message.
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          onSeek(placeOf(event));
      }}
    >
      {children ?? (
        <Bars
          levels={levels}
          done={length ? Math.round((time / length) * levels.length) : 0}
        />
      )}
      <input
        type="range"
        aria-label="Posição no áudio"
        aria-valuetext={duration(time)}
        min={0}
        max={length || 1}
        step="any"
        value={Math.min(time, length || 1)}
        disabled={disabled}
        onChange={(event) => onSeek(event.target.valueAsNumber)}
      />
    </div>
  );
}
