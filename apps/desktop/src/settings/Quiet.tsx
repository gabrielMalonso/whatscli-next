import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Icon } from '../list/icons.tsx';
import type { Use } from './controls.tsx';
import { day, moved, piecesOf } from './quiet.ts';
import type { Grip, Hours } from './quiet.ts';

const steps: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -3,
  PageUp: 3,
};
/** With fewer hours in one piece, the words do not fit in it, also in the smallest window. */
const enough = 9;

const percent = (hours: number): string => `${(hours / day) * 100}%`;

/** From when to when it is silent, in a day that goes from midday to midday. */
export function Quiet({
  values: { quietFrom, quietTo },
  set,
  off,
}: Use & { off: boolean }) {
  const kept: Hours = { from: quietFrom, to: quietTo };
  /** While it is dragged: only where it is left is kept. */
  const [held, setHeld] = useState<Hours | null>(null);
  const grabbed = useRef<{ grip: Grip; at: number } | null>(null);
  const hours = held ?? kept;
  const keep = ({ from, to }: Hours) => {
    if (from !== kept.from || to !== kept.to)
      void set({ quietFrom: from, quietTo: to });
  };
  const letGo = () => {
    grabbed.current = null;
    setHeld(null);
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    const part = (event.target as Element).closest<HTMLElement>('[data-grip]');
    if (!part || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grabbed.current = { grip: part.dataset.grip as Grip, at: event.clientX };
  };
  /** Where the pointer has it now. */
  const dragged = (event: PointerEvent<HTMLElement>): Hours | null => {
    if (!grabbed.current) return null;
    const { grip, at } = grabbed.current;
    const hour = event.currentTarget.offsetWidth / day;
    return moved(kept, grip, Math.round((event.clientX - at) / hour));
  };
  const end = (grip: 'from' | 'to', name: string, place: number) => (
    <span
      role="slider"
      tabIndex={0}
      className="grip"
      data-grip={grip}
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={day - 1}
      aria-valuenow={hours[grip]}
      aria-valuetext={`${hours[grip]}h`}
      title={name}
      style={{ left: percent(place) }}
      onKeyDown={(event: KeyboardEvent) => {
        const by = steps[event.key];
        if (!by) return;
        event.preventDefault();
        keep(moved(kept, grip, by));
      }}
    />
  );
  const pieces = piecesOf(hours);
  const first = pieces[0]!;
  const last = pieces.at(-1)!;
  const longest = pieces.toSorted(([a, b], [c, d]) => d - c - (b - a))[0]!;
  const fits = longest[1] - longest[0] >= enough;
  /** Beside it, where there is more room. */
  const after = pieces.length > 1 || day - last[1] >= first[0];
  const words = (
    <>
      <Icon name="moon" />
      {hours.from}h – {hours.to}h
    </>
  );
  return (
    <div className="quiet" inert={off}>
      <div
        className="day"
        role="group"
        aria-label="Horário de silêncio"
        onPointerDown={onPointerDown}
        onPointerMove={(event) => setHeld(dragged(event))}
        onPointerUp={(event) => {
          const left = dragged(event);
          if (left) keep(left);
          letGo();
        }}
        onPointerCancel={letGo}
      >
        {pieces.map(([begin, end], index) => (
          <span
            key={index}
            className="silent"
            data-grip="both"
            style={{ left: percent(begin), right: percent(day - end) }}
          >
            {fits && begin === longest[0] && words}
          </span>
        ))}
        {!fits && (
          <span
            className="beside"
            style={
              after
                ? { left: percent(last[1]) }
                : { right: percent(day - first[0]) }
            }
          >
            {words}
          </span>
        )}
        {end('from', 'Começo do silêncio', first[0])}
        {end('to', 'Fim do silêncio', last[1])}
      </div>
      <div className="ticks" aria-hidden="true">
        {[12, 18, 0, 6, 12].map((hour, index) => (
          <span key={index}>{hour}h</span>
        ))}
      </div>
    </div>
  );
}
