import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import { EmojiButton } from '../emoji/EmojiButton.tsx';
import { useSuggestions } from '../emoji/Suggestions.tsx';
import { Icon } from '../list/icons.tsx';
import { formatPhone } from '../list/text.ts';
import { recordings } from '../recording/all.ts';
import { RecordingBar, Tool } from '../recording/RecordingBar.tsx';
import type { Recording } from '../recording/recordings.ts';
import { Add } from '../sending/Add.tsx';
import type { OnFiles } from '../sending/Add.tsx';
import { takesText } from '../sending/attached.ts';
import { Files } from '../sending/Files.tsx';
import type { Shipping, Tray } from '../sending/shipping.ts';
import type { Message } from './message.ts';
import { QuoteBox } from './Row.tsx';
import type { Author } from './Row.tsx';
import { writable } from './address.ts';
import { composing } from './typing.ts';
import type { Writing } from './writing.ts';
import './composer.css';

/** The text box of one chat, or its voice message. Only Enter or the button sends, once a press. */
export function Composer({
  whose,
  writing,
  jid,
  box,
  authorOf,
  latest,
  onSend,
  onFiles,
  recording,
  onRecord,
  onSendVoice,
  tray,
  shipping,
  holder,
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
  /** The voice message of this chat, which can have begun before. */
  recording: Recording;
  /** Null until the chat is read. */
  onRecord: (() => void) | null;
  onSendVoice: () => void;
  /** The files that wait here, and the address they were chosen under. */
  tray: Tray | null;
  shipping: Shipping;
  holder: string;
}) {
  const draft = useSyncExternalStore(
    writing.subscribe,
    useCallback(() => writing.draft(jid), [writing, jid]),
  );
  const notice = useSyncExternalStore(
    writing.subscribe,
    useCallback(() => writing.notice(jid), [writing, jid]),
  );
  const voice = useSyncExternalStore(recordings.subscribe, recording.snapshot);
  const speaking = voice.state !== 'empty';
  const bar = useRef<HTMLDivElement>(null);
  const before = useRef(speaking);
  // The bar takes the keyboard as the text box goes, and gives it back, unless the person is
  // writing somewhere else, such as in a search.
  useEffect(() => {
    if (speaking === before.current) return;
    before.current = speaking;
    if (!document.activeElement?.matches('input, textarea'))
      (speaking ? bar : box).current?.focus({ preventScroll: true });
  }, [speaking, box]);
  // Nobody is recorded out of sight: another chat, another account, or messages being chosen.
  useEffect(() => () => void recording.pause(), [recording]);
  const text = draft?.text ?? '';
  const waits = !!tray && (tray.items.length > 0 || tray.preparing > 0);
  const quote = draft?.quote ? latest(draft.quote) : null;
  const cancel = () => {
    writing.quote(jid, null);
    box.current?.focus();
  };
  const suggestions = useSuggestions(box, text);
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    // First: an Enter that chooses an emoji never sends.
    if (suggestions.takes(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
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
  // Its number has no room beside the buttons, and is under the mouse.
  const answers =
    whose &&
    `Responder por ${whose.account.name} ${formatPhone(`+${whose.account.account}`)}`;
  const account = whose && (
    <span
      className="answers"
      id="answers"
      role="note"
      title={answers!}
      aria-label={answers!}
    >
      <Whose part={whose} />
    </span>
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
      {voice.problem && (
        <div className="refusal" role="alert">
          <span>{voice.problem}</span>
          <button type="button" onClick={() => recording.warn(null)}>
            Fechar
          </button>
        </div>
      )}
      {tray?.problem && (
        <div className="refusal" role="alert">
          <span>{tray.problem}</span>
          <button type="button" onClick={() => shipping.dismiss(holder)}>
            Fechar
          </button>
        </div>
      )}
      <div
        className="box"
        // All of it is the text box, also between its buttons. The keyboard never leaves the text.
        onMouseDown={(event) => {
          if (
            event.button !== 0 ||
            !box.current ||
            (event.target as Element).closest('button, textarea, dialog, .menu')
          )
            return;
          event.preventDefault();
          box.current.focus();
        }}
      >
        {quote && (
          <div
            className="answering"
            role="group"
            aria-label={`Respondendo a ${authorOf(quote).name}`}
          >
            <QuoteBox
              original={quote}
              quote={{
                jid: quote.jid,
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
              className="cancel only-icon"
              aria-label="Cancelar a resposta"
              onClick={cancel}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        {waits && (
          <Files
            tray={tray}
            shipping={shipping}
            jid={holder}
            onRemoved={() => box.current?.focus()}
          />
        )}
        {speaking ? (
          <RecordingBar
            recording={recording}
            view={voice}
            bar={bar}
            account={account}
            onRecord={() => onRecord?.()}
            onSend={onSendVoice}
          />
        ) : (
          <div className="typing">
            <Add
              label="Anexar"
              disabled={!onFiles}
              onFiles={(files, as) => onFiles?.(files, as)}
            />
            <EmojiButton box={box} onOpen={suggestions.close} />
            {/* The copy gives the box its height: measuring it would move the messages. */}
            <div className="field" data-text={`${text}\n`}>
              <textarea
                ref={box}
                rows={1}
                dir="auto"
                aria-label="Mensagem"
                aria-describedby={whose ? 'files answers' : 'files'}
                placeholder={
                  tray?.items.some(takesText) ? 'Legenda' : 'Mensagem'
                }
                value={text}
                onChange={(event) => {
                  writing.write(jid, event.target.value);
                  suggestions.look();
                }}
                onSelect={suggestions.look}
                onBlur={suggestions.close}
                onKeyDown={onKeyDown}
                {...suggestions.props}
              />
            </div>
            {suggestions.strip}
            {account}
            {waits || text.trim() ? (
              // Two buttons: with one, the key that sends could go on and record.
              <Tool
                key="send"
                icon="send"
                label="Enviar"
                className="send"
                disabled={waits && tray.preparing > 0}
                onClick={onSend}
              />
            ) : (
              <Tool
                key="record"
                icon="audio"
                label="Gravar áudio"
                className="send record"
                disabled={!onRecord}
                // The second click of two on "Enviar", which was here, is not for this.
                onClick={({ detail }) => {
                  if (detail < 2) onRecord?.();
                }}
              />
            )}
          </div>
        )}
      </div>
    </footer>
  );
}
