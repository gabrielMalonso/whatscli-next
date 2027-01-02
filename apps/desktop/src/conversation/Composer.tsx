import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { EmojiButton } from '../emoji/EmojiButton.tsx';
import { useSuggestions } from '../emoji/Suggestions.tsx';
import { formatPhone } from '../list/text.ts';
import { recordings } from '../recording/all.ts';
import { RecordingBar, Tool } from '../recording/RecordingBar.tsx';
import type { Recording } from '../recording/recordings.ts';
import { Add } from '../sending/Add.tsx';
import type { OnFiles } from '../sending/Add.tsx';
import { takesText } from '../sending/attached.ts';
import { Files } from '../sending/Files.tsx';
import { StickerButton } from '../stickers/StickerButton.tsx';
import type { Favoring } from '../stickers/favoring.ts';
import type { OnSticker } from '../stickers/StickerButton.tsx';
import type { Shipping, Tray } from '../sending/shipping.ts';
import { Answering } from './Answering.tsx';
import { Marks, changeEnd, useMentioning } from './Mentioning.tsx';
import { silent } from './mentions.ts';
import type { Message } from './message.ts';
import type { Author } from './Row.tsx';
import { whatsApp, writable } from './address.ts';
import { useTextBox } from './box.ts';
import { composing } from './typing.ts';
import type { Writing } from './writing.ts';
import './composer.css';

/** The text box of one chat, or its voice message. Only its key, the button or a sticker sends, once a press. */
export function Composer({
  account: owner,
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
  onSticker,
  favoring,
  tray,
  shipping,
  holder,
}: {
  /** The one of the chat. */
  account: AccountView;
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
  /** Null until the chat is read. */
  onSticker: OnSticker | null;
  favoring: Favoring;
  /** The files that wait here, and the address they were chosen under. */
  tray: Tray | null;
  shipping: Shipping;
  holder: string;
}) {
  const draft = useSyncExternalStore(writing.subscribe, () =>
    writing.draft(jid),
  );
  const notice = useSyncExternalStore(writing.subscribe, () =>
    writing.notice(jid),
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
  const words = draft ?? silent;
  const { text } = words;
  const waits = !!tray && (tray.items.length > 0 || tray.preparing > 0);
  const quote = draft?.quote ? latest(draft.quote) : null;
  const cancel = () => {
    writing.quote(jid, null);
    box.current?.focus();
  };
  const suggestions = useSuggestions(box, text);
  const mentioning = useMentioning(box, words, owner, jid, {
    latest: () => writing.draft(jid) ?? silent,
    mention: (one) => writing.mention(jid, one),
  });
  const look = () => {
    suggestions.look();
    mentioning.look();
  };
  const closeLists = () => {
    suggestions.close();
    mentioning.close();
  };
  const keys = useTextBox(box, onSend);
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    // First: an Enter that chooses an emoji or a person never sends.
    if (suggestions.takes(event) || mentioning.takes(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    mentioning.grasp(event);
    // Held since it threw a voice message away, it leaves the quote.
    if (event.key === 'Escape' && quote && !event.repeat) cancel();
    else if (!keys.takes(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  if (!writable(jid))
    return (
      <footer className="composer">
        <p className="closed">
          {jid === whatsApp
            ? 'Só o WhatsApp escreve nesta conversa.'
            : 'Não dá para escrever nesta conversa.'}
        </p>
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
        <Answering quote={quote} authorOf={authorOf} onCancel={cancel} />
        {waits && (
          <Files
            tray={tray}
            shipping={shipping}
            jid={holder}
            onGone={() => box.current?.focus()}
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
              disabled={!onFiles}
              onFiles={(files, as) => onFiles?.(files, as)}
            />
            <EmojiButton box={box} onOpen={closeLists} />
            {/* The copy gives the box its height: measuring it would move the messages. */}
            <div className="field" data-text={`${text}\n`}>
              {words.mentions.length > 0 && <Marks words={words} />}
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
                  writing.write(jid, event.target.value, changeEnd(event));
                  keys.changed(event);
                  look();
                }}
                onSelect={look}
                onBlur={closeLists}
                onKeyDown={onKeyDown}
                {...keys.props}
                {...suggestions.props}
                {...mentioning.props}
              />
            </div>
            {suggestions.strip}
            {mentioning.list}
            {account}
            <StickerButton
              account={owner.account}
              box={box}
              onSticker={onSticker}
              favoring={favoring}
            />
            {waits || text.trim() ? (
              // Two buttons: with one, the key that sends could go on and record.
              <Tool
                key="send"
                icon="send"
                label="Enviar"
                className="send"
                disabled={waits && tray.preparing > 0}
                onClick={keys.send}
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
