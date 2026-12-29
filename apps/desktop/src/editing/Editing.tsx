import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { editable } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import type { ChatAddress } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import { tooLong } from '../conversation/writing.ts';
import { Icon } from '../list/icons.tsx';
import { written } from './written.ts';
import './editing.css';

/** Writes a message again, below it as it is now. Only Enter or the button saves, once. */
export function Editing({
  message,
  bubble,
  chat,
  online,
  doing,
  name,
  reread,
  onClose,
}: {
  /** As it is now: it can change with the window open. */
  message: Message;
  /** The message, as the conversation draws it. */
  bubble: ReactNode;
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  /** What the message calls who it mentions. */
  name: (jid: string) => string;
  reread: (key: string) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const stored = message.text ?? '';
  // As it opened, so that each name still goes back to its number.
  const [first] = useState(() => {
    const unsaved = doing.unsaved(message);
    return {
      stored,
      // Then others may see another text, and putting this one back is a change too.
      uncertain: unsaved?.uncertain ?? false,
      ...written(unsaved?.text ?? stored, message.mentions, name),
    };
  });
  const [text, setText] = useState(first.text);
  const [late, setLate] = useState(false);
  useEffect(() => {
    dialog.current!.showModal();
    const box = field.current!;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  const next = first.back(text).trim();
  const problem = !online
    ? 'Sem conexão com o WhatsApp.'
    : late || message.deletion
      ? 'Esta mensagem não pode mais ser editada. Copie o texto se precisar dele.'
      : tooLong(next)
        ? 'O texto é longo demais para uma mensagem.'
        : null;
  const ready =
    !problem && next !== '' && (first.uncertain || next !== stored.trim());
  const save = () => {
    if (done.current || !ready) return;
    const target = editable(message, chat);
    // The time ran out with the window open.
    if (!target) return setLate(true);
    done.current = true;
    void doing.edit(
      message,
      target,
      { text: next, typed: text.trim() },
      online,
      reread,
    );
    dialog.current!.close();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
    if (key !== 'Enter' || shiftKey || ctrlKey || altKey || metaKey) return;
    // 229 is a key that belongs to an accent or another input method still being typed.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) save();
  };
  return (
    <dialog
      ref={dialog}
      className="editing"
      aria-labelledby="editing-title"
      onClose={onClose}
    >
      <header>
        <button
          type="button"
          aria-label="Fechar"
          onClick={() => dialog.current!.close()}
        >
          <Icon name="close" />
        </button>
        <h2 id="editing-title">Editar mensagem</h2>
      </header>
      <div className="before">
        {/* Only to be seen: its photo, links and menu are for the conversation. */}
        <ol className="entries" inert>
          {bubble}
        </ol>
      </div>
      {/* Always there, or a screen reader would not say what comes. */}
      <p role="status">
        {problem ??
          (stored !== first.stored &&
            'O texto desta mensagem mudou. Salvar troca o texto acima pelo seu.')}
      </p>
      <div className="writing">
        <div className="field" data-text={`${text}\n`}>
          <textarea
            ref={field}
            rows={1}
            dir="auto"
            // With a correction waiting, macOS would keep the click on "Salvar" to itself.
            autoCorrect="off"
            aria-label="Novo texto"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <button
          type="button"
          className="send"
          aria-label="Salvar"
          disabled={!ready}
          onClick={save}
        >
          <Icon name="sent" />
        </button>
      </div>
    </dialog>
  );
}
