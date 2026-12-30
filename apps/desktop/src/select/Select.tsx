import { useEffect, useLayoutEffect, useRef } from 'react';
import { mac } from '../conversation/typing.ts';
import { mediaKind } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { oneLine } from '../list/text.ts';
import { Check } from './Check.tsx';
import { selectable, walk } from './choosing.ts';
import type { Chosen } from './choosing.ts';
import './select.css';

/** The box beside a message while some are being chosen. All of its row is for it. */
export function Choice({
  message,
  chosen,
  onChoose,
}: {
  message: Message;
  chosen: boolean;
  onChoose: (chosen: Chosen) => void;
}) {
  const words =
    oneLine(message.text ?? '').slice(0, 80) ||
    mediaKind(message.contentType)?.[1] ||
    'mensagem';
  return (
    <label
      className="choice"
      onMouseDown={(event) => {
        // Or the web view would select the words between.
        if (event.shiftKey) event.preventDefault();
      }}
    >
      <Check
        aria-label={`Selecionar: ${words}`}
        checked={chosen}
        disabled={!selectable(message)}
        // It is a click, also from the space bar.
        onChange={({ nativeEvent, currentTarget }) => {
          // The arrows go on from here: on macOS a click gives a box no keyboard, nor with Shift.
          currentTarget.focus({ preventScroll: true });
          onChoose({
            key: message.key,
            through: (nativeEvent as MouseEvent).shiftKey,
          });
        }}
      />
    </label>
  );
}

/** Something to do with every chosen message. */
export type SelectAction = {
  label: string;
  icon: IconName;
  /** Why it cannot be done with these, or null. Empty when another action says it. */
  problem: string | null;
  run: () => void;
};

/** What is said in words, in the color of the app, and has a key: Cmd or Ctrl with S. */
export type MainAction = {
  label: string;
  /** Its whole name. */
  full: string;
  icon: IconName;
  disabled: boolean;
  run: (event: { altKey: boolean }) => void;
};

/** In place of the text box while messages are being chosen. */
export function SelectBar({
  count,
  actions,
  main,
  onWalk,
  onCancel,
}: {
  count: number;
  actions: readonly SelectAction[];
  main: MainAction;
  /** The keyboard went to another message with Shift: both are chosen. */
  onWalk: (keys: readonly string[]) => void;
  onCancel: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  // The text box, which had the keyboard, is gone.
  useEffect(() => bar.current!.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
      const arrow = key === 'ArrowUp' || key === 'ArrowDown';
      if ((key !== 'Escape' && !arrow) || event.defaultPrevented) return;
      // A menu, a window or a search closes first, and has its own arrows.
      if (document.querySelector('dialog[open], .menu')) return;
      if ((event.target as Element).matches('input:not([type=checkbox])'))
        return;
      if (!arrow) {
        event.preventDefault();
        return onCancel();
      }
      const place = bar.current!.closest('.conversation')!;
      const target = event.target as Node;
      // From a list beside the conversation they are of that list. A box that goes far out of sight
      // leaves the keyboard nowhere.
      if (target !== document.body && !place.contains(target)) return;
      if (altKey || ctrlKey || metaKey) return;
      event.preventDefault();
      const boxes = place.querySelectorAll<HTMLInputElement>(
        '.choice input:enabled',
      );
      const went = walk([...boxes], key === 'ArrowUp');
      if (went && shiftKey)
        onWalk(
          [went.from, went.to].flatMap(
            (box) => box?.closest<HTMLElement>('.entry')?.dataset.key ?? [],
          ),
        );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, onWalk]);
  const latestMain = useRef(main);
  useLayoutEffect(() => {
    latestMain.current = main;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { key, ctrlKey, metaKey, altKey, shiftKey, repeat } = event;
      const wanted = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
      if (key !== 's' || !wanted || altKey || shiftKey) return;
      if (event.defaultPrevented || repeat) return;
      if (document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      const { disabled, run } = latestMain.current;
      if (!disabled) run(event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const problem = actions.find((action) => action.problem)?.problem;
  return (
    <footer
      ref={bar}
      className="select-bar"
      role="group"
      aria-label="Seleção"
      tabIndex={-1}
    >
      <button
        type="button"
        className="only-icon"
        aria-label="Cancelar a seleção"
        onClick={onCancel}
      >
        <Icon name="close" />
      </button>
      <p role="status">
        {count === 1 ? '1 selecionada' : `${count} selecionadas`}
        {problem && <span> {problem}</span>}
      </p>
      {actions.map(({ label, icon, problem, run }) => (
        <IconButton
          key={label}
          name={label}
          icon={icon}
          disabled={!count || problem !== null}
          onClick={run}
        />
      ))}
      <button
        type="button"
        className="main"
        aria-label={main.full}
        title={main.full}
        disabled={main.disabled}
        onClick={main.run}
      >
        <Icon name={main.icon} />
        {main.label}
      </button>
    </footer>
  );
}
