import {
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { transcribe } from '../bridge.ts';
import type { Said } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { HoldContext } from '../conversation/Scroller.tsx';
import { fade } from '../conversation/unfold.ts';
import { Icon } from '../list/icons.tsx';
import { safeText } from '../list/text.ts';
import type { File } from './files.ts';
import { voiceAfter } from './look.ts';
import {
  inTurn,
  paragraphsOf,
  pieceAt,
  placesOf,
  sentencesOf,
} from './paragraphs.ts';
import { player, useScene } from './scene.tsx';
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

/** The same three lines as the icon, each from its start, as if they were being written. */
const Writing = () => (
  <svg className="icon writing" viewBox="0 0 24 24" aria-hidden>
    <path d="M3 5h18" />
    <path d="M3 12h12" />
    <path d="M3 19h14" />
  </svg>
);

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
  const waiting = transcript?.state === 'waiting';
  // Why it did not come takes the line.
  if (audio?.state === 'failed' && !ready && !waiting) return null;
  const lost = transcript?.state === 'failed' && told(transcript).way === null;
  const name =
    ready || waiting ? 'Transcrição automática, pode ter erros' : 'Transcrever';
  return (
    <button
      type="button"
      className="to-words only-icon"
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
      {waiting ? <Writing /> : <Icon name="text" />}
    </button>
  );
}

/** Under the audio: its words once they were asked for, or why there are none. */
export function Transcript({ message }: { message: Message }) {
  const { connected, askKey } = useScene();
  const hold = useContext(HoldContext);
  const { transcript, start, turn } = useTranscript(message);
  switch (transcript?.state) {
    case undefined:
      return null;
    case 'waiting':
      return (
        // The button shows it. This only says it.
        <span className="coming" role="status" aria-label="Transcrevendo…" />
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
          message={message}
          said={transcript.said}
          whole={transcript.whole}
          onWhole={() => turn('whole')}
        />
      ) : null;
  }
}

type Places = ReturnType<typeof placesOf>;

/** Longer than any pace takes to show the words. */
const shown = 700;

/**
 * Its words, which show one after the other when a click opened them: see `unfold.ts`. Then they
 * are one text again, or a screen reader could stop at each of them.
 */
function InTurn({
  piece,
  places,
}: {
  piece: { text: string };
  places: Places | null;
}) {
  if (!places) return piece.text;
  const { first, total } = places;
  return inTurn(piece.text, first.get(piece)!, total).map(
    ({ text, at }, index) => (
      <span
        key={index}
        className="in-turn"
        style={{ '--at': at.toFixed(3) } as CSSProperties}
      >
        {text}
      </span>
    ),
  );
}

/** The one being said lights up, and a click on one plays from there. */
function Timed({
  message,
  pieces,
  places,
}: {
  message: Message;
  pieces: readonly Said['parts'][number][];
  places: Places | null;
}) {
  const { account, files, messages } = useScene();
  const { key } = message;
  // Only its number, so the text is drawn again only when it changes.
  const now = useSyncExternalStore(player.subscribe, () => {
    const playing = player.of(account, key);
    return playing ? pieceAt(pieces, playing.time) : null;
  });
  const next = (after: string) => voiceAfter(messages(), after);
  return paragraphsOf(pieces).map((paragraph, index) => (
    <p key={index} className={now === null ? undefined : 'playing'}>
      <span className="selectable">
        {paragraph.map((piece, at) => (
          <Fragment key={at}>
            <span
              className={piece === pieces[now ?? -1] ? 'part now' : 'part'}
              onClick={() => {
                // The end of a selection is no click. With the keyboard, the slider does this.
                if (getSelection()?.isCollapsed !== false)
                  player.playFrom(files, message, next, piece.start);
              }}
            >
              <InTurn piece={piece} places={places} />
            </span>{' '}
          </Fragment>
        ))}
      </span>
    </p>
  ));
}

function Words({
  message,
  said,
  whole,
  onWhole,
}: {
  message: Message;
  said: Said;
  whole: boolean;
  onWhole: () => void;
}) {
  const { copy } = useScene();
  const hold = useContext(HoldContext);
  const words = said.text;
  const parts = useMemo(
    () =>
      said.parts.map(({ text, start }) => ({ text: safeText(text), start })),
    [said],
  );
  const sentences = useMemo(() => sentencesOf(safeText(words)), [words]);
  const broken = useSyncExternalStore(player.subscribe, () =>
    player.isBroken(message.key),
  );
  const timed = parts.length > 1 && !broken;
  const [coming, setComing] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setComing(false), shown);
    return () => clearTimeout(timer);
  }, []);
  const places = useMemo(
    () => (coming ? placesOf(timed ? parts : sentences) : null),
    [coming, timed, parts, sentences],
  );
  const cut = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(whole);
  useLayoutEffect(() => {
    const box = all.current!.parentElement!;
    return () => fade(box);
  }, []);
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
          {!words ? (
            <p className="none">Nenhuma fala reconhecida.</p>
          ) : timed ? (
            <Timed message={message} pieces={parts} places={places} />
          ) : (
            paragraphsOf(sentences).map((one, index) => (
              <p key={index}>
                <span className="selectable">
                  {one.map((piece, at) => (
                    <Fragment key={at}>
                      <InTurn piece={piece} places={places} />{' '}
                    </Fragment>
                  ))}
                </span>
              </p>
            ))
          )}
        </div>
      </div>
      {words && (
        <button
          type="button"
          className="only-icon"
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
