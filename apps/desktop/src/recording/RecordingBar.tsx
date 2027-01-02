import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { composing } from '../conversation/typing.ts';
import { covered } from '../keyboard.ts';
import { IconButton } from '../list/IconButton.tsx';
import type { IconName } from '../list/icons.tsx';
import { duration } from '../media/look.ts';
import { player } from '../media/scene.tsx';
import { Passing, Track } from '../media/Track.tsx';
import { barsOf } from './recordings.ts';
import type { Recording, RecordingView } from './recordings.ts';
import './recording.css';

/** An icon alone, with its whole name under the mouse too. */
export const Tool = ({
  icon,
  label,
  className = 'tool only-icon',
  disabled = false,
  onClick,
}: {
  icon: IconName;
  label: string;
  className?: string;
  disabled?: boolean;
  onClick: (event: MouseEvent) => void;
}) => (
  <IconButton
    name={label}
    icon={icon}
    className={className}
    disabled={disabled}
    // The messages and the box behind keep the keyboard where it is.
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  />
);

/** What is here so far, to hear before it goes. */
function Held({
  recording,
  view: { levels, seconds, state },
}: {
  recording: Recording;
  view: RecordingView;
}) {
  const sound = useRef<HTMLAudioElement>(null);
  const [now, setNow] = useState({ time: 0, playing: false });
  useEffect(() => {
    const element = sound.current!;
    return () => {
      element.pause();
      player.forget(element);
      URL.revokeObjectURL(element.src);
    };
  }, []);
  const toggle = async () => {
    if (now.playing) return sound.current?.pause();
    if (!sound.current?.src) {
      const file = await recording.file();
      // It went away meanwhile.
      if (!sound.current) return;
      sound.current.src = URL.createObjectURL(file);
    }
    player.give(sound.current);
    await sound.current.play().catch(() => {});
  };
  const see = () => {
    const { currentTime, paused, ended } = sound.current!;
    setNow({ time: ended ? 0 : currentTime, playing: !paused && !ended });
  };
  const begun = now.playing || now.time > 0;
  return (
    <>
      <audio
        ref={sound}
        onPlay={see}
        onPause={see}
        onEnded={see}
        onTimeUpdate={see}
        onSeeked={see}
        onError={() =>
          recording.warn('Não deu para ouvir aqui. O áudio continua inteiro.')
        }
      />
      <Tool
        icon={now.playing ? 'pause' : 'play'}
        label={now.playing ? 'Parar de ouvir' : 'Ouvir'}
        disabled={state === 'leaving'}
        onClick={() => void toggle()}
      />
      <time>{duration(begun ? now.time : seconds)}</time>
      <Track
        levels={barsOf(levels)}
        time={now.time}
        length={seconds}
        disabled={!begun}
        onSeek={(time) => (sound.current!.currentTime = time)}
      />
    </>
  );
}

/** In place of the text box, from the click on the microphone until it goes or is thrown away. */
export function RecordingBar({
  recording,
  view,
  bar,
  account,
  onRecord,
  onSend,
}: {
  recording: Recording;
  view: RecordingView;
  bar: RefObject<HTMLDivElement | null>;
  /** Who sends it, among the buttons, as with a text. */
  account: ReactNode;
  /** Goes on with it. */
  onRecord: () => void;
  onSend: () => void;
}) {
  const { state, seconds, levels, full } = view;
  const live = state === 'opening' || state === 'recording';
  // Esc does what the bin does, wherever the keyboard is in the chat.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Held since it closed something, it is not for this.
      if (event.repeat || composing(event)) return;
      // What is open over the chat or beside it closes first, and nothing goes out of sight.
      const element = bar.current!;
      if (covered() || element.closest('.with-panel')) return;
      if (getComputedStyle(element).visibility === 'hidden') return;
      event.preventDefault();
      recording.discard();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recording, bar]);
  return (
    <div
      ref={bar}
      className="recording"
      role="group"
      aria-label="Mensagem de voz"
      tabIndex={-1}
    >
      <Tool
        icon="trash"
        label="Descartar"
        disabled={state === 'leaving'}
        onClick={() => recording.discard()}
      />
      <div className={state === 'opening' ? 'field opening' : 'field'}>
        {live ? (
          <>
            <span
              className="live"
              role="status"
              aria-label={
                state === 'recording' ? 'Gravando' : 'Abrindo o microfone'
              }
            />
            <time>{duration(seconds)}</time>
            <div className="track">
              <Passing levels={levels} />
            </div>
          </>
        ) : (
          <Held recording={recording} view={view} />
        )}
      </div>
      {account}
      {live ? (
        <Tool
          key="pause"
          icon="pause"
          label="Pausar"
          onClick={() => void recording.pause()}
        />
      ) : (
        <Tool
          key="record"
          icon="audio"
          label="Continuar gravando"
          disabled={full || state === 'leaving'}
          onClick={onRecord}
        />
      )}
      <Tool
        icon="send"
        label="Enviar"
        className="send"
        // Before the first sound there is nothing to send.
        disabled={state === 'leaving' || !levels.length}
        onClick={onSend}
      />
    </div>
  );
}
