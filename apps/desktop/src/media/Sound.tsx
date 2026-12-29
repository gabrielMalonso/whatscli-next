import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { duration, levelsOf, voiceAfter } from './look.ts';
import {
  Pending,
  Unplayable,
  heard,
  player,
  useFile,
  useNear,
  useScene,
} from './scene.tsx';
import { Track, cardBars } from './Track.tsx';
import { ToWords } from './Transcript.tsx';

/** On a Mac a click does not, and the space bar would scroll the messages. */
const focusPlay = (event: MouseEvent<HTMLElement>) =>
  event.currentTarget
    .closest('.audio')!
    .querySelector<HTMLElement>('.play')!
    .focus({ preventScroll: true });

/** What it is, and whether it was heard, which its colors show. */
function nameOf(voice: boolean, known: boolean | null): string {
  if (!voice) return 'Áudio';
  if (known === null) return 'Mensagem de voz';
  return `Mensagem de voz, ${known ? 'ouvida' : 'não ouvida'}`;
}

/** A voice message or another audio: its wave, and under it what plays it. */
export function Sound({ message }: { message: Message }) {
  const { account, files, messages } = useScene();
  const { voice, seconds, waveform } = message.media!;
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  // A song can be large, so it waits for the click.
  const file = useFile(message, 'audio', near && voice);
  const { key } = message;
  const playing = useSyncExternalStore(player.subscribe, () => player.of(key));
  const broken = useSyncExternalStore(player.subscribe, () =>
    player.isBroken(key),
  );
  const known = useSyncExternalStore(heard.subscribe, () =>
    heard.of(account, message),
  );
  const inPlayer = playing !== null;
  const ended = useRef(-Infinity);
  useLayoutEffect(
    () =>
      inPlayer ? () => void (ended.current = performance.now()) : undefined,
    [inPlayer],
  );
  const levels = useMemo(() => levelsOf(waveform, cardBars), [waveform]);
  const next = (after: string) => voiceAfter(messages(), after);
  const toggle = () => player.toggle(files, message, next);
  const length = playing?.length ?? seconds ?? 0;
  const time = playing?.time ?? 0;
  const failed = file?.state === 'failed';
  const loading = playing?.playing && file?.state === 'waiting';
  const unheard = voice && known === false;
  const idle = failed || broken;
  return (
    <div
      ref={box}
      className={unheard ? 'audio unheard' : 'audio'}
      role="group"
      aria-label={nameOf(voice, known)}
    >
      {broken ? (
        <Unplayable />
      ) : failed ? (
        <Pending
          file={file}
          onRetry={(reupload) => {
            files.retry(key, reupload);
            // Nothing else wants a song. A voice message comes, and waits to be played.
            if (!voice) toggle();
          }}
        />
      ) : (
        // A click on the wave is one on the play button too.
        <div onClick={focusPlay}>
          <Track
            levels={levels}
            time={time}
            length={length}
            disabled={!playing || !!loading}
            onStart={(time) => player.playFrom(files, message, next, time)}
            // After a drag to the end, the next audio has the player.
            onSeek={(time) => player.of(key) && player.seek(time)}
          />
        </div>
      )}
      <div className="controls">
        <button
          type="button"
          // Not heard, it is full of color, as the one that sends.
          className={unheard && !idle ? 'play' : 'play only-icon'}
          aria-label={playing?.playing ? 'Pausar' : 'Tocar'}
          title={playing?.playing ? 'Pausar' : 'Tocar'}
          disabled={idle}
          onClick={(event) => {
            focusPlay(event);
            toggle();
          }}
        >
          {!loading && <Icon name={playing?.playing ? 'pause' : 'play'} />}
        </button>
        {loading && (
          <span className="loading" role="status" aria-label="Carregando" />
        )}
        {!voice ? (
          <span className="kind">
            <Icon name="song" />
          </span>
        ) : playing?.playing ? (
          <button
            type="button"
            className="rate"
            aria-label={`Velocidade ${playing.rate}×`}
            title="Velocidade"
            onClick={() => player.faster()}
          >
            {String(playing.rate).replace('.', ',')}×
          </button>
        ) : (
          <ToWords message={message} audio={file} ended={ended} />
        )}
        <span
          className="length"
          // As wide as it gets, so what comes after it stays.
          style={{ minWidth: `${duration(length).length}ch` }}
        >
          {length > 0 && duration(time || length)}
        </span>
        {voice && playing?.playing && (
          <ToWords message={message} audio={file} closes />
        )}
      </div>
    </div>
  );
}
