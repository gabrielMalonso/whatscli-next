import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import { size } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { duration } from '../media/look.ts';
import { Add } from './Add.tsx';
import type { OnFiles } from './Add.tsx';
import type { Attached } from './attached.ts';
import type { Shipping, Tray } from './shipping.ts';
import './sending.css';

const names = {
  image: ['foto', 'fotos'],
  video: ['vídeo', 'vídeos'],
  audio: ['áudio', 'áudios'],
  document: ['documento', 'documentos'],
} as const;
const together = new Intl.ListFormat('pt-BR');

const summary = ({ items }: Tray): string =>
  together.format(
    Object.entries(names).flatMap(([kind, [one, many]]) => {
      const count = items.filter(({ file }) => file.kind === kind).length;
      return count ? [`${count} ${count === 1 ? one : many}`] : [];
    }),
  );

const iconOf = ({ kind }: Attached) => (kind === 'audio' ? 'audio' : 'file');
/** What the still image of a video does not say. */
const measures = ({ seconds, blob }: Attached): string =>
  [seconds !== null && duration(seconds), size(blob.size)]
    .filter(Boolean)
    .join(' · ');

/** What was chosen for a chat, before anything leaves: each file, its caption, and for whom. */
export function TrayView({
  tray,
  shipping,
  jid,
  title,
  whose,
  onFiles,
  onSend,
  back,
}: {
  tray: Tray;
  shipping: Shipping;
  jid: string;
  /** The name of the chat it goes to. */
  title: string;
  /** The account it goes from, when others are in the same list. */
  whose: Named | null;
  onFiles: OnFiles;
  onSend: () => void;
  /** What gets the keyboard once this closes. */
  back: RefObject<HTMLElement | null>;
}) {
  const [chosen, choose] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { items, preparing, problem } = tray;
  const at = Math.max(
    0,
    items.findIndex(({ file }) => file.id === chosen),
  );
  const item = items[at];
  const id = item?.file.id;
  const whole = useRef<HTMLDivElement>(null);
  /** Whether the mouse was pressed here since the last key. */
  const pressed = useRef(false);
  // Without a caption to write yet, Esc must still be heard.
  useEffect(() => {
    const tray = whole.current!;
    const active = document.activeElement;
    // A file can be ready while the person writes elsewhere, such as in a search, and the
    // conversation can be covered: then Enter would send what they do not mean or see.
    const elsewhere =
      active &&
      active !== document.body &&
      !tray.closest('.conversation')!.contains(active);
    if (leaving || elsewhere || getComputedStyle(tray).visibility === 'hidden')
      return;
    (field.current ?? tray).focus();
    // Also when one of the files was taken out, because its button had the keyboard.
  }, [id, leaving, items.length]);
  useEffect(() => {
    const box = back.current;
    return () => box?.focus();
  }, [back]);
  const show = (file: string) => {
    choose(file);
    // Another one gives the keyboard to its caption; the one already here has to take it back.
    // Never under the question, where Enter means its answer.
    if (file === id && !leaving) (field.current ?? whole.current)?.focus();
  };
  const leave = () => (items.length ? setLeaving(true) : shipping.empty(jid));
  const onKeyDown = (event: KeyboardEvent) => {
    // No key reaches the chat behind.
    event.stopPropagation();
    pressed.current = false;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (leaving) setLeaving(false);
      else leave();
    }
    // An audio has no caption to press it in.
    if (
      event.key === 'Enter' &&
      !leaving &&
      event.target === whole.current &&
      item?.file.kind === 'audio'
    ) {
      // Or the text box, which has the keyboard next, would take it too.
      event.preventDefault();
      if (!event.repeat) onSend();
    }
  };
  return (
    <div
      ref={whole}
      className="tray"
      tabIndex={-1}
      role="dialog"
      aria-label={`Enviar para ${title}${whose ? ` por ${whose.called}` : ''}`}
      onKeyDown={onKeyDown}
      onMouseDownCapture={() => {
        pressed.current = true;
      }}
    >
      <header>
        <button type="button" aria-label="Voltar" onClick={leave}>
          <Icon name="close" />
        </button>
        <div>
          <strong>
            Enviar para <bdi>{title}</bdi>
          </strong>
          {whose && (
            <span className="size from">
              Por <Whose part={whose} number />
            </span>
          )}
          <span className="size">
            {preparing ? 'Preparando…' : summary(tray)}
          </span>
        </div>
      </header>
      {leaving ? (
        <div className="choices" role="alert">
          <span>
            Descartar{' '}
            {items.length === 1 ? 'o arquivo' : `os ${items.length} arquivos`}?
          </span>
          <button type="button" onClick={() => shipping.empty(jid)}>
            Descartar
          </button>
          <button type="button" autoFocus onClick={() => setLeaving(false)}>
            Continuar
          </button>
        </div>
      ) : (
        problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )
      )}
      <div className="shown">
        {item?.file.picture ? (
          <img
            draggable={false}
            src={item.file.picture.url}
            alt={item.file.name}
          />
        ) : (
          item && (
            <div className="sheet">
              <Icon name={iconOf(item.file)} />
              <span dir="auto">{item.file.name}</span>
              <span className="size">{measures(item.file)}</span>
            </div>
          )
        )}
      </div>
      {item?.file.note && (
        <p className="warning size">
          {item.file.kind === 'video' && `${measures(item.file)}. `}
          {item.file.note}
        </p>
      )}
      {item && item.file.kind !== 'audio' && (
        <textarea
          ref={field}
          key={id}
          rows={2}
          // Even with the longest letters, what the runtime takes.
          maxLength={20_000}
          dir="auto"
          aria-label="Legenda"
          placeholder="Adicione uma legenda"
          value={item.caption}
          onChange={(event) => shipping.caption(jid, id!, event.target.value)}
          onKeyDown={(event) => {
            const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
            if (key !== 'Enter' || shiftKey || ctrlKey || altKey || metaKey)
              return;
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            // Holding the key is one press.
            if (!event.repeat) onSend();
          }}
        />
      )}
      <footer>
        <div className="strip-of-files">
          {items.map(({ file }) => (
            <span key={file.id} className="one">
              <button
                type="button"
                aria-label={file.name}
                aria-current={file.id === id}
                onClick={() => show(file.id)}
                // With a correction waiting in the caption, macOS keeps the press to itself, so
                // there is no click, and what comes next would go in the caption of another file.
                // A release whose press did come, here or elsewhere, may end a selection of text.
                onMouseUp={({ button }) => {
                  const kept = document.activeElement === field.current;
                  if (button === 0 && kept && !pressed.current) show(file.id);
                }}
              >
                {file.picture ? (
                  <img draggable={false} src={file.picture.url} alt="" />
                ) : (
                  <Icon name={iconOf(file)} />
                )}
              </button>
              <button
                type="button"
                className="take-out"
                aria-label={`Tirar ${file.name}`}
                onClick={() => shipping.remove(jid, file.id)}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          <Add label="Adicionar mais" onFiles={onFiles} />
        </div>
        <button
          type="button"
          className="send"
          aria-label={`Enviar ${items.length}`}
          disabled={!items.length || preparing > 0}
          onClick={onSend}
        >
          <Icon name="send" />
        </button>
      </footer>
    </div>
  );
}
