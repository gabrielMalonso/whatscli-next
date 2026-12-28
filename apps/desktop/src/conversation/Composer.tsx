import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Icon } from '../list/icons.tsx';
import type { Message } from './message.ts';
import { QuoteBox } from './Row.tsx';
import type { Author } from './Row.tsx';
import { writable } from './writing.ts';
import type { Writing } from './writing.ts';
import './composer.css';

/** The text box of one chat. Only Enter or the button sends, once for each press. */
export function Composer({
  writing,
  jid,
  box,
  authorOf,
  onSend,
}: {
  writing: Writing;
  jid: string;
  /** For whoever opens the chat to give it the keyboard. */
  box: RefObject<HTMLTextAreaElement | null>;
  authorOf: (message: Message) => Author;
  onSend: () => void;
}) {
  const draft = useSyncExternalStore(
    writing.subscribe,
    useCallback(() => writing.draft(jid), [writing, jid]),
  );
  const notice = useSyncExternalStore(
    writing.subscribe,
    useCallback(() => writing.notice(jid), [writing, jid]),
  );
  const text = draft?.text ?? '';
  const quote = draft?.quote ?? null;
  const typed = useRef('');
  // A text that was not typed here, such as a kept draft, is continued from its end.
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || text === typed.current) return;
    typed.current = text;
    if (field !== document.activeElement)
      field.setSelectionRange(text.length, text.length);
  }, [box, text]);
  const cancel = () => {
    writing.quote(jid, null);
    box.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // 229 is a key that belongs to an accent or another input method still being typed.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && quote) cancel();
    else if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      // Holding the key is one press.
      if (!event.repeat) onSend();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  if (!writable(jid))
    return (
      <footer className="composer">
        <p className="closed">Não dá para escrever nesta conversa.</p>
      </footer>
    );
  return (
    <footer className="composer">
      {notice && (
        <div className="refusal" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={() => writing.dismiss(jid)}>
            Fechar
          </button>
        </div>
      )}
      {quote && (
        <div
          className="answering"
          role="group"
          aria-label={`Respondendo a ${authorOf(quote).name}`}
        >
          <QuoteBox
            quote={{
              participant: null,
              deleted: false,
              text: quote.text,
              contentType: quote.contentType,
            }}
            author={authorOf(quote)}
          />
          <button
            type="button"
            className="cancel"
            aria-label="Cancelar a resposta"
            onClick={cancel}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      <div className="writing">
        {/* The copy gives the box its height: measuring it would move the messages. */}
        <div className="field" data-text={`${text}\n`}>
          <textarea
            ref={box}
            rows={1}
            dir="auto"
            aria-label="Mensagem"
            placeholder="Digite uma mensagem"
            value={text}
            onChange={(event) => {
              typed.current = event.target.value;
              writing.write(jid, event.target.value);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <button
          type="button"
          className="send"
          aria-label="Enviar"
          disabled={!text.trim()}
          // The box keeps the keyboard.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onSend}
        >
          <Icon name="send" />
        </button>
      </div>
    </footer>
  );
}
