import { useEffect, useRef } from 'react';
import { mediaKind } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { oneLine } from '../list/text.ts';
import { forwardable } from './forwarding.ts';
import './select.css';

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
  const can = forwardable(message) !== null;
  const words =
    oneLine(message.text ?? '').slice(0, 80) ||
    mediaKind(message.contentType)?.[1] ||
    'mensagem';
  return (
    <label
      className="choice"
      title={can ? undefined : 'Esta mensagem não pode ser encaminhada'}
    >
      <input
        type="checkbox"
        aria-label={`Selecionar: ${words}`}
        checked={chosen}
        disabled={!can}
        onChange={() => onChoose(message)}
      />
    </label>
  );
}

/** In place of the text box while messages are being chosen. */
export function SelectBar({
  count,
  onCancel,
  onForward,
}: {
  count: number;
  onCancel: () => void;
  onForward: () => void;
}) {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current!.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A menu, a window or a search closes first.
      if (document.querySelector('dialog[open], [role=menu]')) return;
      if ((event.target as Element).matches('input:not([type=checkbox])'))
        return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <footer className="select-bar" role="group" aria-label="Seleção">
      <button type="button" aria-label="Cancelar a seleção" onClick={onCancel}>
        <Icon name="close" />
      </button>
      <span role="status">
        {count === 1 ? '1 selecionada' : `${count} selecionadas`}
      </span>
      <button
        ref={next}
        type="button"
        aria-label="Encaminhar"
        title="Encaminhar"
        disabled={!count}
        onClick={onForward}
      >
        <Icon name="share" />
      </button>
    </footer>
  );
}
