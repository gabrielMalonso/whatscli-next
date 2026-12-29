import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { transcribe } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { HoldContext } from '../conversation/Scroller.tsx';
import { Icon } from '../list/icons.tsx';
import { safeText } from '../list/text.ts';
import type { File } from './files.ts';
import { paragraphsOf } from './paragraphs.ts';
import { useScene } from './scene.tsx';
import { Transcripts, told } from './transcripts.ts';

export const transcripts = new Transcripts(transcribe);

function useTranscript(message: Message) {
  const { account, askKey } = useScene();
  const transcript = useSyncExternalStore(transcripts.subscribe, () =>
    transcripts.get(account, message),
  );
  const start = async () => {
    if (!(await transcripts.start(account, message))) askKey();
  };
  return {
    transcript,
    start: () => void start(),
    turn: (what: 'open' | 'whole') => transcripts.turn(account, message, what),
  };
}

/** In the line of the audio: asks for its words, and then opens and closes them. */
export function ToWords({
  message,
  audio,
}: {
  message: Message;
  audio: File | null;
}) {
  const { connected } = useScene();
  const hold = useContext(HoldContext);
  const { transcript, start, turn } = useTranscript(message);
  const ready = transcript?.state === 'ready' ? transcript : null;
  // Beside why the audio did not come there is no room, and nothing to ask for.
  if (!ready && audio?.state === 'failed') return null;
  const waiting = transcript?.state === 'waiting';
  const lost = transcript?.state === 'failed' && told(transcript).way === null;
  const name =
    ready || waiting ? 'Transcrição automática, pode ter erros' : 'Transcrever';
  return (
    <button
      type="button"
      className="to-words"
      aria-label={name}
      title={name}
      aria-expanded={ready ? ready.open : undefined}
      // Not `disabled`, which would take the keyboard from it.
      aria-disabled={waiting}
      disabled={
        !ready && !waiting && (!connected || audio?.state !== 'ready' || lost)
      }
      onClick={(event) => {
        if (waiting) return;
        const button = event.currentTarget;
        // On a Mac a click does not, and coming back from the settings ends where it was.
        button.focus({ preventScroll: true });
        hold(button, true);
        if (ready) turn('open');
        else start();
      }}
    >
      <Icon name="text" />
    </button>
  );
}

/** Under the audio: its words once they were asked for, their shape until then, or why not. */
export function Transcript({ message }: { message: Message }) {
  const { connected, askKey } = useScene();
  const hold = useContext(HoldContext);
  const { transcript, start, turn } = useTranscript(message);
  switch (transcript?.state) {
    case undefined:
      return null;
    case 'waiting':
      return (
        <div
          className="transcript coming"
          role="status"
          aria-label="Transcrevendo…"
        >
          <span />
          <span />
          <span />
        </div>
      );
    case 'failed': {
      const { reason, way } = told(transcript);
      return (
        <div className="transcript failed">
          <span role="status">{reason}</span>
          {way === 'settings' && (
            <button type="button" onClick={askKey}>
              Configurações
            </button>
          )}
          {way === 'again' && (
            <button
              type="button"
              disabled={!connected}
              onClick={(event) => {
                const icon = event.currentTarget
                  .closest('.bubble')!
                  .querySelector<HTMLElement>('.to-words');
                // This one goes away now.
                if (icon) {
                  icon.focus({ preventScroll: true });
                  hold(icon, true);
                }
                start();
              }}
            >
              Tentar de novo
            </button>
          )}
        </div>
      );
    }
    case 'ready':
      return transcript.open ? (
        <Words
          words={transcript.words}
          whole={transcript.whole}
          onWhole={() => turn('whole')}
        />
      ) : null;
  }
}

function Words({
  words,
  whole,
  onWhole,
}: {
  words: string;
  whole: boolean;
  onWhole: () => void;
}) {
  const { copy } = useScene();
  const hold = useContext(HoldContext);
  const paragraphs = useMemo(() => paragraphsOf(safeText(words)), [words]);
  const cut = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(whole);
  // Before it is painted, so the button does not come a moment later.
  useLayoutEffect(() => {
    if (whole) return;
    const measure = () =>
      setLong(all.current!.offsetHeight > cut.current!.clientHeight + 1);
    measure();
    // Another width breaks other lines.
    const sizes = new ResizeObserver(measure);
    sizes.observe(all.current!);
    return () => sizes.disconnect();
  }, [whole]);
  return (
    <div className="transcript said">
      <div
        ref={cut}
        className={
          whole ? 'words-in' : long ? 'words-in cut long' : 'words-in cut'
        }
      >
        <div ref={all} dir="auto">
          {paragraphs.length ? (
            paragraphs.map((text, index) => (
              <p key={index}>
                <span className="selectable">{text}</span>
              </p>
            ))
          ) : (
            <p className="none">Nenhuma fala reconhecida.</p>
          )}
        </div>
      </div>
      {words && (
        <button
          type="button"
          aria-label="Copiar o texto"
          title="Copiar"
          onClick={() => copy(words)}
        >
          <Icon name="copy" />
        </button>
      )}
      {long && (
        <button
          type="button"
          className="whole"
          aria-expanded={whole}
          onClick={(event) => {
            // Reading goes on where it was; and what closes is above its button.
            hold(whole ? event.currentTarget : cut.current!);
            onWhole();
          }}
        >
          {whole ? 'Ver menos' : 'Ver tudo'}
        </button>
      )}
    </div>
  );
}
