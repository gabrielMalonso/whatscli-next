import type { CSSProperties } from 'react';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { hoursOf } from './fields.ts';
import type { Hour, Tally } from './fields.ts';
import { markOf } from './told.ts';

/** With so few in its fullest hour, no bar is as high as it can be. */
const leastFull = 4;
const actions = (count: number): string =>
  `${count} ${count === 1 ? 'ação' : 'ações'}`;

/** How much agents did in one day, and in each of its hours. A click on one shows only it. */
export function Day({
  day,
  name,
  tally,
  partial,
  messagesOnly,
  hour,
  onHour,
}: {
  day: number;
  name: string;
  tally: Tally | undefined;
  /** There can be more that was not read yet. */
  partial: boolean;
  messagesOnly: boolean;
  hour: Hour | null;
  onHour: (hour: Hour | null) => void;
}) {
  const kinds = tally?.kinds ?? new Map<string, number>();
  const totals: [IconName, string, number][] = [
    ['send', 'Mensagens', kinds.get('send') ?? 0],
    ...[...kinds]
      .filter(([kind]) => kind !== 'send')
      .sort(([, one], [, other]) => other - one)
      .map(([kind, count]): [IconName, string, number] => [
        ...markOf(kind),
        count,
      ]),
  ];
  const counts = (messagesOnly ? tally?.messages : tally?.hours) ?? [];
  const hours = hoursOf(counts);
  const full = Math.max(leastFull, ...counts);
  return (
    <section className="day" aria-label={name}>
      <div className="totals">
        {totals.map(([icon, label, count]) => (
          <span
            key={label}
            role="img"
            aria-label={`${label}: ${count}${partial ? ' ou mais' : ''}`}
            title={label}
          >
            <Icon name={icon} />
            {count}
            {partial && '+'}
          </span>
        ))}
      </div>
      <div className="bars">
        {hours.map((one) => {
          const count = counts[one] ?? 0;
          const on = hour?.hour === one;
          return (
            <button
              key={one}
              type="button"
              aria-label={`${one}h, ${actions(count)}`}
              title={`${one}h: ${actions(count)}`}
              aria-pressed={on}
              disabled={!count && !on}
              onClick={() => onHour(on ? null : { day, hour: one })}
            >
              <i style={{ '--part': count / full } as CSSProperties} />
            </button>
          );
        })}
      </div>
      <div className="scale" aria-hidden="true">
        <span>{hours[0]}h</span>
        <span>{hour ? `${name}, ${hour.hour}h` : name}</span>
        <span>{hours.at(-1)}h</span>
      </div>
    </section>
  );
}
