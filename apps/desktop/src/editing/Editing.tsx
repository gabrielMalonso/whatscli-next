import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AccountView } from '../accounts.ts';
import { editable } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import type { SentText } from '../bridge.ts';
import type { ChatAddress } from '../conversation/address.ts';
import {
  Marks,
  changeEnd,
  useMentioning,
} from '../conversation/Mentioning.tsx';
import {
  afterChange,
  asEdited,
  asWritten,
  trimmed,
  withMention,
} from '../conversation/mentions.ts';
import type { Words } from '../conversation/mentions.ts';
import type { Message } from '../conversation/message.ts';
import { useTextBox } from '../conversation/box.ts';
import { composing } from '../conversation/typing.ts';
import { tooLong } from '../conversation/writing.ts';
import { Icon } from '../list/icons.tsx';
import './editing.css';

/** Writes a message again, below it as it is now. Only its key or the button saves, once. */
export function Editing({
  message,
  account,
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
  /** Its account. */
  account: AccountView;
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
  // As it opened.
  const [first] = useState(() => {
    const unsaved = doing.unsaved(message);
    const text = unsaved?.text ?? stored;
    const { mentions } = message;
    return {
      stored,
      // Then others may see another text, and putting this one back is a change too.
      uncertain: unsaved?.uncertain ?? false,
      words:
        typeof text === 'string'
          ? asWritten(text, mentions, name)
          : asWritten(text.text, text.mentions ?? [], name),
    };
  });
  const [words, draw] = useState(first.words);
  /** The same, also before it is drawn. */
  const latest = useRef(words);
  const setWords = (words: Words) => {
    latest.current = words;
    draw(words);
  };
  const [late, setLate] = useState(false);
  useEffect(() => {
    dialog.current!.showModal();
    const box = field.current!;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  const toSave = (words: Words) => asEdited(trimmed(words), message.mentions);
  const textOf = (next: SentText) =>
    typeof next === 'string' ? next : next.text;
  const problemOf = (next: SentText) =>
    !online
      ? 'Sem conexão com o WhatsApp.'
      : late || message.deletion
        ? 'Esta mensagem não pode mais ser editada. Copie o texto se precisar dele.'
        : tooLong(textOf(next))
          ? 'O texto é longo demais para uma mensagem.'
          : null;
  const isReady = (next: SentText) =>
    !problemOf(next) &&
    textOf(next) !== '' &&
    (first.uncertain || textOf(next) !== stored.trim());
  const save = () => {
    const words = latest.current;
    const next = toSave(words);
    if (done.current || !isReady(next)) return;
    const target = editable(message, chat);
    // The time ran out with the window open.
    if (!target) return setLate(true);
    done.current = true;
    void doing.edit(
      message,
      target,
      { text: next, typed: words.text.trim() },
      online,
      reread,
    );
    dialog.current!.close();
  };
  const keys = useTextBox(field, save);
  const mentioning = useMentioning(
    field,
    words,
    account,
    message.jid,
    {
      latest: () => latest.current,
      mention: (one) => setWords(withMention(latest.current, one)),
    },
    { withEveryone: false },
  );
  const next = toSave(words);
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
          className="only-icon"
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
        {problemOf(next) ??
          (stored !== first.stored &&
            'O texto desta mensagem mudou. Salvar troca o texto acima pelo seu.')}
      </p>
      <div className="writing">
        <div className="field" data-text={`${words.text}\n`}>
          {words.mentions.length > 0 && <Marks words={words} />}
          <textarea
            ref={field}
            rows={1}
            dir="auto"
            aria-label="Novo texto"
            value={words.text}
            {...keys.props}
            onChange={(event) => {
              const text = event.target.value;
              const before = latest.current;
              const mentions = afterChange(before, text, changeEnd(event));
              setWords({ text, mentions });
              keys.changed(event);
              mentioning.look();
            }}
            onSelect={mentioning.look}
            onBlur={mentioning.close}
            onKeyDown={(event) => {
              if (composing(event.nativeEvent)) return;
              // First: an Enter that chooses a person never saves, nor does that Esc close.
              if (mentioning.takes(event)) return event.preventDefault();
              mentioning.grasp(event);
              keys.takes(event);
            }}
            {...mentioning.props}
          />
        </div>
        {mentioning.list}
        <button
          type="button"
          className="send"
          aria-label="Salvar"
          disabled={!isReady(next)}
          onClick={keys.send}
        >
          <Icon name="sent" />
        </button>
      </div>
    </dialog>
  );
}
