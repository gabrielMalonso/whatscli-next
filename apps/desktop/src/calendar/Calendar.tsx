import { useEffect, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { Floating } from '../actions/Floating.tsx';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import type { Dates } from '../conversation/Scroller.tsx';
import { record } from '../json.ts';
import { IconButton } from '../list/IconButton.tsx';
import { list } from '../list/rows.ts';
import {
  dayOf,
  daysOf,
  monthOf,
  movedByDays,
  movedByMonths,
  secondsOf,
} from './dates.ts';
import { goSince } from './past.ts';
import './calendar.css';

const written = (day: Date, how: Intl.DateTimeFormatOptions) =>
  day.toLocaleDateString('pt-BR', how);
const whole = {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
} as const;

/** The days of a month that have something here, or why nobody knows. */
type Month = { days: ReadonlySet<unknown> } | { problem: string };

async function read(history: History, month: string): Promise<Month> {
  try {
    const answer = await call(history.account, {
      command: 'message-days',
      jid: history.jid,
      month,
      // The days are those of the clock of this computer.
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const days = record(answer)?.days;
    if (!Array.isArray(days)) throw new Error('unexpected answer');
    return { days: new Set(list(days)) };
  } catch (error) {
    return {
      problem:
        record(error)?.code === 'unknown-time-zone'
          ? 'O runtime desta conta não conhece o fuso deste computador.'
          : 'Não deu para ler os dias desta conversa.',
    };
  }
}

/** The days of a conversation, to go to one of them. */
export default function Calendar({
  opener,
  day: onTop,
  history,
  onEnd,
  onClose,
}: Dates & {
  history: History;
  /** Goes to the end of the conversation. */
  onEnd: () => void;
  onClose: () => void;
}) {
  // Under the middle of the date, or over it when there is more room there.
  const [at] = useState(() => {
    const { left, width, top, bottom } = opener.getBoundingClientRect();
    return { x: left + width / 2, y: bottom, beside: { top, bottom }, opener };
  });
  const [today] = useState(() => dayOf(new Date()));
  const [reading] = useState(() => {
    // That of the date itself, in the middle, or of what is at the top.
    const row =
      opener.closest<HTMLElement>('[data-key]') ??
      onTop?.closest<HTMLElement>('[data-key]') ??
      opener.parentElement!.querySelector<HTMLElement>('[data-key]');
    const { messages } = history.snapshot();
    const seconds = messages.find(
      ({ key }) => key === row?.dataset.key,
    )?.timestamp;
    return seconds ? dayOf(new Date(seconds * 1000)) : today;
  });
  /** The one that the arrows are at, in the month on screen. */
  const [day, setDay] = useState(reading);
  const [known, setKnown] = useState<Readonly<Record<string, Month>>>({});
  const month = monthOf(day);
  const now = known[month];
  useEffect(() => {
    if (now) return;
    let here = true;
    void read(history, month).then((answer) => {
      if (here) setKnown((known) => ({ ...known, [month]: answer }));
    });
    return () => {
      here = false;
    };
  }, [history, month, now]);
  const again = ({ currentTarget }: MouseEvent<HTMLElement>) => {
    // The button goes, and the keyboard would go with it.
    currentTarget.closest<HTMLElement>('.calendar')!.focus();
    setKnown(({ [month]: _failed, ...others }) => others);
  };

  const goes = (go: () => void) => () => {
    // From there on, the keys scroll the messages.
    opener.closest('.history')?.querySelector<HTMLElement>('.area')?.focus();
    onClose();
    go();
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const box = event.currentTarget;
    if (event.key === 'Tab') {
      event.preventDefault();
      const stops = [
        ...box.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])'),
      ];
      const from = stops.indexOf(document.activeElement as HTMLElement);
      const by = event.shiftKey ? -1 : 1;
      stops.at(from < 0 && by < 0 ? -1 : (from + by) % stops.length)?.focus();
      return;
    }
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
      event.key
    ];
    const months = { PageUp: -1, PageDown: 1 }[event.key];
    if (!days && !months) return;
    event.preventDefault();
    // The first arrow only goes to the day being read, as in a menu.
    const enters = event.target === box && days;
    flushSync(() =>
      setDay(
        enters
          ? day
          : months
            ? movedByMonths(day, months, today)
            : movedByDays(day, days!, today),
      ),
    );
    box.querySelector<HTMLElement>('.days [tabindex="0"]')!.focus();
  };

  const turn = (by: number, name: string) => {
    const next = movedByMonths(day, by, today);
    const ends = monthOf(next) === month;
    return (
      <IconButton
        className="only-icon"
        name={name}
        icon="back"
        // Not disabled: it would lose the keyboard.
        aria-disabled={ends}
        onClick={() => !ends && setDay(next)}
      />
    );
  };
  const days = daysOf(day);
  return (
    <Floating
      role="dialog"
      label="Ir para uma data"
      className="calendar"
      at={at}
      hearsTab
      onClose={onClose}
      onKey={onKey}
    >
      <div className="month">
        {turn(-1, 'Mês anterior')}
        <b aria-live="polite">
          {written(day, { month: 'long', year: 'numeric' })}
        </b>
        {turn(1, 'Próximo mês')}
      </div>
      <div className="week" aria-hidden="true">
        {[...'DSTQQSS'].map((letter, index) => (
          <span key={index}>{letter}</span>
        ))}
      </div>
      <div className="days" role="group" aria-label="Dias">
        {days.map((one) => {
          const has = now && 'days' in now ? now.days.has(one.getDate()) : null;
          return (
            <button
              key={`${month}-${one.getDate()}`}
              type="button"
              // The first one says where the week begins.
              style={{ gridColumnStart: one.getDay() + 1 }}
              tabIndex={one.getTime() === day.getTime() ? 0 : -1}
              // Nothing stored here is not that nobody wrote.
              aria-label={`${written(one, whole)}${has === false ? ', nada guardado aqui' : ''}`}
              aria-disabled={!has}
              aria-current={
                one.getTime() === reading.getTime() ? 'date' : undefined
              }
              onClick={
                has ? goes(() => goSince(history, secondsOf(one))) : undefined
              }
            >
              {one.getDate()}
            </button>
          );
        })}
      </div>
      {now && 'problem' in now && (
        <div className="problem" role="alert">
          {now.problem}
          <button type="button" onClick={again}>
            Tentar de novo
          </button>
        </div>
      )}
      <div className="ends">
        <button type="button" onClick={goes(() => goSince(history, 0))}>
          Primeira mensagem
        </button>
        <button type="button" onClick={goes(onEnd)}>
          Hoje
        </button>
      </div>
    </Floating>
  );
}
