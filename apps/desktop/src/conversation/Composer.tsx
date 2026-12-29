import { useCallback, useSyncExternalStore } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import { Icon } from '../list/icons.tsx';
import { Add } from '../sending/Add.tsx';
import type { OnFiles } from '../sending/Add.tsx';
import type { Message } from './message.ts';
import { QuoteBox } from './Row.tsx';
import type { Author } from './Row.tsx';
import { writable } from './address.ts';
import type { Writing } from './writing.ts';
import './composer.css';

/** The text box of one chat. Only Enter or the button sends, once for each press. */
export function Composer({
  whose,
  writing,
  jid,
  box,
  authorOf,
  latest,
  onSend,
  onFiles,
  behind,
}: {
  /** The account that answers, when it has to be said. It is that of the chat, always. */
  whose: Named | null;
  writing: Writing;
  jid: string;
  /** For whoever opens the chat to give it the keyboard. */
  box: RefObject<HTMLTextAreaElement | null>;
  authorOf: (message: Message) => Author;
  /** The message as it is now. */
  latest: (message: Message) => Message;
  onSend: () => void;
  /** Null until the chat is read, because nobody knows yet whom a file would go to. */
  onFiles: OnFiles | null;
  /** Something covers it. */
  behind: boolean;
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
  const quote = draft?.quote ? latest(draft.quote) : null;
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
    <footer className="composer" inert={behind}>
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
            original={quote}
            quote={{
              id: quote.id,
              participant: null,
              deleted: quote.deletion !== null,
              text: quote.text,
              mentions: quote.mentions,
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
      {whose && (
        <p className="answers" id="answers">
          Responder por <Whose part={whose} number />
        </p>
      )}
      <div className="writing">
        <Add
          label="Anexar"
          disabled={!onFiles}
          onFiles={(files, as) => onFiles?.(files, as)}
        />
        {/* The copy gives the box its height: measuring it would move the messages. */}
        <div className="field" data-text={`${text}\n`}>
          <textarea
            ref={box}
            rows={1}
            dir="auto"
            aria-label="Mensagem"
            aria-describedby={whose ? 'answers' : undefined}
            placeholder="Digite uma mensagem"
            value={text}
            onChange={(event) => writing.write(jid, event.target.value)}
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
