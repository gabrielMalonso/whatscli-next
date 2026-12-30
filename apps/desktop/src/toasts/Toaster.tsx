import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { Named } from '../account.tsx';
import { AccountPicture } from '../AccountPicture.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { leave } from '../motion.ts';
import { tinted } from '../tint.tsx';
import { drag, hold } from './drag.ts';
import { keepInPlace } from './place.ts';
import type { Kind, Toast, Toasts } from './toasts.ts';
import './toasts.css';

const icons: Record<Kind, IconName> = {
  done: 'done',
  warning: 'alert',
  error: 'error',
  busy: 'busy',
};
/** How many show behind each other. The mouse, or the keyboard, shows them all. */
const inSight = 3;

/** Over everything, and not in the document of any part of it: see `keepInPlace`. */
function makeBox(): HTMLElement {
  const box = document.createElement('section');
  box.className = 'toasts';
  box.popover = 'manual';
  box.ariaLabel = 'Avisos';
  // A click takes the keyboard from nothing, but what can be selected is.
  box.addEventListener('mousedown', (event) => {
    if (!(event.target as Element).closest('.quotes')) event.preventDefault();
  });
  return box;
}

/** What the app says of the accounts on screen, and of itself. */
export function Toaster({
  toasts,
  parts,
}: {
  toasts: Toasts;
  parts: readonly Named[];
}) {
  const all = useSyncExternalStore(toasts.subscribe, toasts.snapshot);
  const [box] = useState(makeBox);
  useEffect(() => () => box.remove(), [box]);
  const shown = all.flatMap((toast) => {
    const part = parts.find((one) => one.account.account === toast.account);
    if (!part && toast.account !== null) return [];
    return [{ toast, part }];
  });
  if (!shown.length) return null;
  return createPortal(
    <Pile
      box={box}
      toasts={toasts}
      shown={shown.toReversed()}
      several={parts.length > 1}
    />,
    box,
  );
}

type Shown = { toast: Toast; part: Named | undefined };

/** Before the toasts, which can only be measured once the box is in the document. */
function InPlace({ box }: { box: HTMLElement }) {
  useLayoutEffect(() => keepInPlace(box), [box]);
  return null;
}

/** They stand one behind the other, the last one in front, and open under the mouse. */
function Pile({
  box,
  toasts,
  shown,
  several,
}: {
  box: HTMLElement;
  toasts: Toasts;
  shown: readonly Shown[];
  several: boolean;
}) {
  const [heights, setHeights] = useState<ReadonlyMap<number, number>>(
    new Map(),
  );
  const [pointed, setPointed] = useState(false);
  /** By their ID, because one can go with the keyboard in it, or while it is dragged. */
  const [focused, setFocused] = useState<number | null>(null);
  const [held, setHeld] = useState<number | null>(null);
  const [away, setAway] = useState(() => !document.hasFocus());
  /** What had the keyboard before one of them. */
  const before = useRef<HTMLElement | null>(null);
  const giveBack = useCallback(
    () => before.current?.focus({ preventScroll: true }),
    [],
  );
  const open =
    pointed || shown.some(({ toast: { id } }) => id === focused || id === held);
  useEffect(() => {
    toasts.pause(open || away);
    return () => toasts.pause(false);
  }, [toasts, open, away]);
  useEffect(() => {
    const look = () => setAway(!document.hasFocus());
    // Not as the pointer enters and leaves: what goes under the mouse says nothing of that.
    const point = ({ target }: Event) =>
      setPointed(box.contains(target as Node));
    const leave = () => setPointed(false);
    const { documentElement } = document;
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    window.addEventListener('pointerover', point);
    documentElement.addEventListener('pointerleave', leave);
    return () => {
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
      window.removeEventListener('pointerover', point);
      documentElement.removeEventListener('pointerleave', leave);
    };
  }, [box]);
  /** Null until it is measured, as a new one first is. */
  const tall = shown.map(({ toast }) => heights.get(toast.id) ?? null);
  const front = tall.find((height) => height !== null);
  const px = (value: number | null | undefined) =>
    value == null ? undefined : `${value}px`;
  return (
    <ol
      onFocus={({ relatedTarget, currentTarget }) => {
        if (
          relatedTarget instanceof HTMLElement &&
          !currentTarget.contains(relatedTarget)
        )
          before.current = relatedTarget;
      }}
      onBlur={() => setFocused(null)}
    >
      <InPlace box={box} />
      {shown.map(({ toast, part }, at) => {
        const above = tall
          .slice(0, at)
          .reduce<number>((sum, height) => sum + (height ?? 0), 0);
        const style = {
          '--at': at,
          '--front': px(at === 0 ? tall[0] : front),
          '--above': px(above),
          '--height': px(tall[at]),
          zIndex: shown.length - at,
        } as CSSProperties;
        return (
          <Card
            key={toast.id}
            toast={toast}
            part={part}
            signed={several}
            named={shown.some(
              (one) =>
                one.toast !== toast &&
                one.toast.text === toast.text &&
                one.toast.name !== toast.name,
            )}
            style={style}
            place={[
              open && 'open',
              at > 0 && 'behind',
              at >= inSight && 'unseen',
            ]}
            box={box}
            onGone={giveBack}
            onHeight={(height) =>
              setHeights((heights) =>
                heights.get(toast.id) === height
                  ? heights
                  : new Map(heights).set(toast.id, height),
              )
            }
            onFocus={() => setFocused(toast.id)}
            onHeld={(held) => setHeld(held ? toast.id : null)}
            onClose={() => toasts.close(toast.id)}
          />
        );
      })}
    </ol>
  );
}

function Card({
  toast: { kind, text, name, undo, action, quotes },
  part,
  signed,
  named,
  style,
  place,
  box,
  onGone,
  onHeight,
  onFocus,
  onHeld,
  onClose,
}: {
  toast: Toast;
  part: Named | undefined;
  /** Says of which account it is. */
  signed: boolean;
  /** Says of which chat it is. */
  named: boolean;
  style: CSSProperties;
  /** Classes, which its picture has too as it goes. */
  place: readonly (string | false)[];
  box: HTMLElement;
  /** It went with the keyboard in it. Always the same function. */
  onGone: () => void;
  onHeight: (height: number) => void;
  onFocus: () => void;
  onHeld: (held: boolean) => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLLIElement>(null);
  const [came, setCame] = useState(false);
  const isProblem = kind === 'error' || kind === 'warning';
  const measure = useRef(onHeight);
  useLayoutEffect(() => {
    measure.current = onHeight;
  });
  useLayoutEffect(() => {
    const element = card.current!;
    const inside = element.firstElementChild as HTMLElement;
    // With its lines above and below.
    const tell = () =>
      measure.current(
        inside.offsetHeight + element.offsetHeight - element.clientHeight,
      );
    tell();
    const sizes = new ResizeObserver(tell);
    sizes.observe(inside);
    return () => {
      sizes.disconnect();
      if (element.contains(document.activeElement)) onGone();
      leave(element, element.className, undefined, box);
    };
  }, [box, onGone]);
  const tint = part && tinted(part.color);
  return (
    <li
      ref={card}
      className={['toast', ...place, !came && 'coming', tint?.className]
        .filter(Boolean)
        .join(' ')}
      style={{ ...style, ...tint?.style }}
      onFocus={onFocus}
      onAnimationEnd={({ target, currentTarget }) => {
        if (target === currentTarget) setCame(true);
      }}
      onPointerDown={({ button, target, currentTarget, nativeEvent }) => {
        if (button !== 0 || kind === 'busy') return;
        const pressed = (target as Element).closest('button');
        if (pressed) return hold(nativeEvent, pressed);
        if ((target as Element).closest('.quotes')) return;
        const edge = box.dataset.edge === 'top' ? -1 : 1;
        drag(nativeEvent, currentTarget, edge, onHeld, onClose);
      }}
    >
      <div data-kind={kind}>
        {signed && part ? (
          <span className="from" title={part.called}>
            <span className="tile" aria-hidden="true">
              <AccountPicture account={part.account} />
            </span>
            <Icon name={icons[kind]} />
          </span>
        ) : (
          <Icon name={icons[kind]} />
        )}
        <p
          className={quotes ? 'quotes' : ''}
          role={isProblem ? 'alert' : 'status'}
        >
          {signed && part && <span className="told">{part.called}: </span>}
          {text}
          {named && name && <bdi>{name}</bdi>}
        </p>
        {undo && (
          <button type="button" className="undo" onClick={undo}>
            Desfazer
          </button>
        )}
        {action && (
          <button
            type="button"
            className="undo"
            aria-label={action.full}
            title={action.full}
            onClick={action.run}
          >
            {action.label}
          </button>
        )}
        {isProblem && (
          <button
            type="button"
            className="shut only-icon"
            title="Fechar"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    </li>
  );
}
