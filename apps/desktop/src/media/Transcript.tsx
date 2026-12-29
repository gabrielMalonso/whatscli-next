import {
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';
import { transcribe } from '../bridge.ts';
import type { Said } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { HoldContext } from '../conversation/Scroller.tsx';
import { Icon } from '../list/icons.tsx';
import { safeText } from '../list/text.ts';
import type { File } from './files.ts';
import { voiceAfter } from './look.ts';
import { paragraphsOf, pieceAt, sentencesOf } from './paragraphs.ts';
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

/**
 * In the line of the audio: asks for its words, and then opens and closes them. While it plays
 * the speed has that place, and beside the time this only closes the open ones.
 */
export function ToWords({
  message,
  audio,
  closes = false,
  ended,
}: {
  message: Message;
  audio: File | null;
  closes?: boolean;
  /** When the audio left the player, and the speed this place. */
  ended?: RefObject<number>;
}) {
  const { connected } = useScene();
  const hold = useContext(HoldContext);
  const { transcript, start, turn } = useTranscript(message);
  const ready = transcript?.state === 'ready' ? transcript : null;
  if (closes && !ready?.open) return null;
  const waiting = transcript?.state === 'waiting';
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
        // Meant for the speed, which was here a moment ago: it must not send the audio.
        if (!ready && ended && performance.now() - ended.current < 500) return;
        // The one that closes goes away with the words.
        const button = closes
          ? event.currentTarget.parentElement!.querySelector<HTMLElement>(
              '.rate',
            )!
          : event.currentTarget;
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
                  .querySelector<HTMLElement>('.to-words, .rate');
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

/** The one being said lights up, and a click on one plays from there. */
function Timed({
  message,
  pieces,
}: {
  message: Message;
  pieces: readonly Said['parts'][number][];
}) {
  const { files, messages } = useScene();
  const { key } = message;
  // Only its number, so the text is drawn again only when it changes.
  const now = useSyncExternalStore(player.subscribe, () => {
    const playing = player.of(key);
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
              {piece.text}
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
  const broken = useSyncExternalStore(player.subscribe, () =>
    player.isBroken(message.key),
  );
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
          {!words ? (
            <p className="none">Nenhuma fala reconhecida.</p>
          ) : parts.length > 1 && !broken ? (
            <Timed message={message} pieces={parts} />
          ) : (
            paragraphsOf(sentencesOf(safeText(words))).map((one, index) => (
              <p key={index}>
                <span className="selectable">
                  {one.map(({ text }) => text).join(' ')}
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
