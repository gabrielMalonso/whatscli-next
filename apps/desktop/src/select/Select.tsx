import { useEffect, useRef } from 'react';
import { mediaKind } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { oneLine } from '../list/text.ts';
import { Check } from './Check.tsx';
import './select.css';

/** One that the runtime can name. What each action takes is for its button to say. */
const selectable = ({ id, stubType }: Message): boolean =>
  id !== null && !stubType;

/** The box beside a message while some are being chosen. All of its row is for it. */
export function Choice({
  message,
  chosen,
  onChoose,
}: {
  message: Message;
  chosen: boolean;
  onChoose: (message: Message) => void;
}) {
  const words =
    oneLine(message.text ?? '').slice(0, 80) ||
    mediaKind(message.contentType)?.[1] ||
    'mensagem';
  return (
    <label className="choice">
      <Check
        aria-label={`Selecionar: ${words}`}
        checked={chosen}
        disabled={!selectable(message)}
        onChange={() => onChoose(message)}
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

/** In place of the text box while messages are being chosen. */
export function SelectBar({
  count,
  actions,
  onCancel,
}: {
  count: number;
  actions: readonly SelectAction[];
  onCancel: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  // The text box, which had the keyboard, is gone.
  useEffect(() => bar.current!.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A menu, a window or a search closes first.
      if (document.querySelector('dialog[open], .menu')) return;
      if ((event.target as Element).matches('input:not([type=checkbox])'))
        return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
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
        <button
          key={label}
          type="button"
          className="only-icon"
          aria-label={label}
          title={label}
          disabled={!count || problem !== null}
          onClick={run}
        >
          <Icon name={icon} />
        </button>
      ))}
    </footer>
  );
}
