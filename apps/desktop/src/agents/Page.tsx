import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { describe, Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import { isOn } from '../accounts.ts';
import { dayLabel } from '../conversation/message.ts';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { missing, rowsAtOnce } from './agents.ts';
import type { Agents, Place } from './agents.ts';
import { Card } from './Card.tsx';
import { Day } from './Day.tsx';
import { dayOf, keyOf, reachOf, rowsOf } from './fields.ts';
import type { Field, Filter, Hour } from './fields.ts';
import type { Act } from './journal.ts';
import { anchorIn, restore } from './steady.ts';
import './agents.css';

/** Drawn before anything says which rows are near the screen. */
const firstDrawn = 12;

const filters: readonly [Filter, IconName, string][] = [
  ['all', 'all', 'Tudo'],
  ['messages', 'send', 'Mensagens'],
  ['needs', 'alert', 'Precisa de você'],
];

/** A day as `dayOf` says it, at noon, because some days have no midnight. */
const dateOf = (day: number): Date =>
  new Date(
    Math.floor(day / 10_000),
    (Math.floor(day / 100) % 100) - 1,
    day % 100,
    12,
  );

/** The accounts that show nothing here, or nothing new, and why. */
function Missing({
  parts,
  agents,
}: {
  parts: readonly Named[];
  agents: Agents;
}) {
  const said = parts.flatMap((part) => {
    const { account } = part;
    const lacks = missing(account, agents.of(account.account));
    const [state] = describe(account);
    const words =
      account.status !== 'connected' || !account.online
        ? state
        : lacks === 'old'
          ? 'Serviço antigo'
          : lacks === 'failed'
            ? 'Não deu para ler'
            : null;
    return words ? [{ part, words }] : [];
  });
  if (!said.length) return null;
  return (
    <ul className="missing">
      {said.map(({ part, words }) => (
        <li key={part.account.account}>
          <Whose part={part} />
          <span>{words}</span>
        </li>
      ))}
    </ul>
  );
}

function Nothing({
  icon,
  words,
  busy = false,
}: {
  icon: IconName;
  words: string;
  busy?: boolean;
}) {
  return (
    <div className={busy ? 'nothing busy' : 'nothing'} role="status">
      <span className="drawn" aria-hidden="true">
        <Icon name={icon} />
        {icon === 'agent' && <i />}
      </span>
      <p>{words}</p>
    </div>
  );
}

/** What agents did in every account: see docs/agents.md. */
export function Page({
  agents,
  parts,
  onOpen,
  onClose,
}: {
  agents: Agents;
  /** Every account, also the ones that are off. */
  parts: readonly Named[];
  onOpen: (field: Field, act: Act | null) => void;
  onClose: () => void;
}) {
  useSyncExternalStore(agents.subscribe, agents.snapshot);
  // Where the person was, when they come back from a conversation.
  const [place, setPlace] = useState<Place>(agents.place);
  const [viewed, setViewed] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const sight = useRef<IntersectionObserver>(null);
  /** Where the page itself scrolled to, until the person scrolls. */
  const own = useRef<number | null>(null);
  const change = (some: Partial<Place>) => {
    agents.keep(some);
    setPlace(agents.place);
  };

  const now = new Date();
  const today = dayOf(now.getTime());
  const { filter, hour, onTop, opened } = place;
  const needs = agents.needs();
  const rows = rowsOf(agents.fields(hour), {
    filter,
    hour,
    today,
    reasons: ({ key }) => needs.get(key) ?? [],
    onTop: ({ key }) =>
      onTop
        ? onTop.has(key)
        : opened?.key === key
          ? opened.onTop || needs.has(key)
          : needs.has(key),
  });
  const reach = reachOf(
    rows,
    place.reach,
    agents.place.anchor?.key,
    rowsAtOnce,
  );
  const drawn = rows.slice(0, reach);
  const isNear = (key: string, index: number): boolean =>
    place.near.has(key) || (!place.heights.has(key) && index < firstDrawn);
  const near = drawn.flatMap((row, index) =>
    row.type === 'field' && isNear(row.field.key, index) ? [row.field] : [],
  );
  const firstDay = rows.findIndex(
    (row) => row.type === 'title' && row.day !== null,
  );
  /** Those that stand first, under "Precisa de você". */
  const above = new Set(
    rows
      .slice(0, firstDay < 0 ? rows.length : firstDay)
      .flatMap((row) => (row.type === 'field' ? [row.field.key] : [])),
  );
  const day = hour?.day ?? viewed ?? rowDay(rows[0], today);
  const name = dayLabel(dateOf(day), now);
  const accounts = parts.filter(({ account }) => isOn(account));
  const reading = accounts.some(
    ({ account }) => missing(account, agents.of(account.account)) === 'reading',
  );

  useEffect(() => {
    if (reach > agents.place.reach) agents.keep({ reach });
  }, [agents, reach]);
  // Every time: what is near can have become longer.
  useEffect(() => agents.show(near));
  useEffect(() => () => agents.show(null), [agents]);

  const keepPlace = useCallback(() => {
    const isBack = restore(box.current!, list.current!, agents.place.anchor);
    own.current = isBack ? box.current!.scrollTop : null;
  }, [agents]);
  const look = () => {
    // It also hears of the page's own scroll, and a row can have come above since: that is not
    // where the person went, and `keepPlace` is about to put it right.
    const isOwn = box.current!.scrollTop === own.current;
    if (!isOwn) own.current = null;
    const anchor = isOwn
      ? agents.place.anchor
      : anchorIn(box.current!, list.current!);
    agents.keep({ anchor });
    if (!anchor !== !onTop) change({ onTop: anchor && above });
    const row = drawn.find((one) => keyOf(one) === anchor?.key);
    setViewed(row ? rowDay(row, today) : null);
  };

  // Back where the person was, or at the top of what they chose to see.
  useLayoutEffect(() => {
    if (agents.place.anchor) keepPlace();
    else box.current!.scrollTop = 0;
  }, [agents, filter, hour, keepPlace]);
  useLayoutEffect(() => {
    const back = agents.place.opened?.key;
    const field =
      back &&
      list.current!.querySelector<HTMLElement>(
        `[data-key="${CSS.escape(back)}"] .name`,
      );
    (field || box.current!).focus({ preventScroll: true });
  }, [agents]);

  useEffect(() => {
    const element = box.current!;
    // Before it is drawn: nothing that comes, or grows, above moves what is being read.
    const steady = new ResizeObserver(keepPlace);
    steady.observe(list.current!);
    const observer = new IntersectionObserver(
      (entries) => {
        const { near: known, heights, reach } = agents.place;
        const next = new Set(known);
        let more = false;
        for (const {
          target,
          isIntersecting,
          boundingClientRect: { height },
        } of entries) {
          const { key } = (target as HTMLElement).dataset;
          if (!key) more ||= isIntersecting;
          else if (isIntersecting) next.add(key);
          else {
            if (target.isConnected && !target.classList.contains('far'))
              heights.set(key, height);
            next.delete(key);
          }
        }
        agents.keep({ near: next, reach: more ? reach + rowsAtOnce : reach });
        setPlace(agents.place);
      },
      { root: element, rootMargin: '100% 0%' },
    );
    sight.current = observer;
    return () => {
      steady.disconnect();
      observer.disconnect();
    };
  }, [agents, keepPlace]);
  useEffect(() => {
    for (const row of list.current!.children) sight.current!.observe(row);
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('dialog:modal')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = (some: Pick<Partial<Place>, 'filter' | 'hour'>) => {
    setViewed(null);
    change({ anchor: null, onTop: null, reach: rowsAtOnce, ...some });
  };
  const chooseHour = (next: Hour | null) => {
    const { anchor, reach, onTop, before } = agents.place;
    if (next && !hour) agents.keep({ before: { anchor, reach, onTop } });
    choose({ hour: next });
    if (!next && before) change(before);
  };

  return (
    <dialog open className="agents" aria-label="Agentes">
      <header>
        <button
          type="button"
          className="only-icon"
          aria-label="Voltar às conversas"
          onClick={onClose}
        >
          <Icon name="back" />
        </button>
        <h1>Agentes</h1>
        <div role="group" aria-label="Mostrar">
          {filters.map(([one, icon, label]) => (
            <IconButton
              key={one}
              name={label}
              icon={icon}
              aria-pressed={one === filter}
              onClick={() => choose({ filter: one, hour: null })}
            />
          ))}
        </div>
      </header>
      {filter !== 'needs' && rows.length > 0 && (
        <Day
          day={day}
          name={name}
          tally={agents.days.get(day)}
          partial={agents.isPartial(day)}
          messagesOnly={filter === 'messages'}
          hour={hour}
          onHour={chooseHour}
        />
      )}
      <div className="area" ref={box} tabIndex={-1} onScroll={look}>
        <Missing parts={parts} agents={agents} />
        <ol ref={list}>
          {drawn.map((row, index) => {
            if (row.type === 'title')
              return (
                <li key={row.key} data-key={row.key} className="of-day">
                  <h2>
                    {row.day === null
                      ? 'Precisa de você'
                      : dayLabel(dateOf(row.day), now)}
                  </h2>
                </li>
              );
            const { field, reasons } = row;
            const part = parts.find(
              ({ account }) => account.account === field.account,
            );
            const desk = agents.of(field.account);
            if (!part || !desk || !isNear(field.key, index))
              return (
                <li
                  key={field.key}
                  data-key={field.key}
                  className="far"
                  style={{ height: place.heights.get(field.key) }}
                />
              );
            return (
              <li key={field.key} data-key={field.key}>
                <Card
                  field={field}
                  why={reasons}
                  desk={desk}
                  part={part}
                  several={accounts.length > 1}
                  dated={above.has(field.key)}
                  now={now}
                  unfolded={place.unfolded.has(field.key)}
                  onUnfold={() =>
                    change({
                      unfolded: new Set([...place.unfolded, field.key]),
                    })
                  }
                  onOpen={(act) => {
                    agents.leaveFor(field, above.has(field.key));
                    onOpen(field, act);
                  }}
                />
              </li>
            );
          })}
          {drawn.length < rows.length && <li key={`more ${drawn.length}`} />}
        </ol>
        {rows.length === 0 ? (
          reading ? (
            <Nothing icon="agent" words="Lendo…" busy />
          ) : filter === 'needs' ? (
            <Nothing icon="sent" words="Nada precisa de você" />
          ) : (
            <Nothing icon="agent" words="Nenhum agente passou por aqui" />
          )
        ) : (
          reading &&
          drawn.length === rows.length && <p className="reading">Lendo…</p>
        )}
      </div>
    </dialog>
  );
}

const rowDay = (
  row: ReturnType<typeof rowsOf>[number] | undefined,
  today: number,
): number => row?.day ?? today;
