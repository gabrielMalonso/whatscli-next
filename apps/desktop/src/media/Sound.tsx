import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent } from 'react';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Clock, Play } from './Controls.tsx';
import { levelsOf, voiceAfter } from './look.ts';
import { Ribbon } from './Ribbon.tsx';
import {
  Pending,
  Unplayable,
  heard,
  player,
  sights,
  useFile,
  useNear,
  useScene,
} from './scene.tsx';
import { Track } from './Track.tsx';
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

/** A voice message or another audio, in one line. Nothing in it moves aside as it plays. */
export function Sound({ message }: { message: Message }) {
  const { account, files, messages, shown, title } = useScene();
  const { voice, seconds, waveform } = message.media!;
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  // A song can be large, so it waits for the click.
  const file = useFile(message, 'audio', near && voice);
  const { key } = message;
  const playing = useSyncExternalStore(player.subscribe, () =>
    player.of(account, key),
  );
  const broken = useSyncExternalStore(player.subscribe, () =>
    player.isBroken(key),
  );
  const left = useSyncExternalStore(player.subscribe, () =>
    player.leftAt(account, message),
  );
  const known = useSyncExternalStore(heard.subscribe, () =>
    heard.of(account, message),
  );
  const levels = useMemo(() => levelsOf(waveform), [waveform]);
  const next = (after: string) => voiceAfter(messages(), after);
  const toggle = () => player.toggle(files, message, next);
  const length = playing?.length ?? seconds ?? 0;
  const time = playing?.time ?? left;
  const partOf = useCallback(
    (time: number) => (length ? Math.min(1, time / length) : 0),
    [length],
  );
  const now = useCallback(
    () => partOf(player.timeOf(account, key)),
    [partOf, account, key],
  );
  // What plays can have come for another view of the chat, which was left.
  const failed = file?.state === 'failed' && !playing;
  const loading = !!playing?.playing && !playing.begun;
  const unheard = voice && known === false;
  const idle = failed || broken;
  const followed = playing !== null && shown;
  useLayoutEffect(
    () => (followed ? sights.follow(box.current!, title()) : undefined),
    [followed, title],
  );
  return (
    <div
      ref={box}
      className={unheard ? 'audio unheard' : 'audio'}
      role="group"
      aria-label={nameOf(voice, known)}
    >
      <Play
        playing={playing?.playing ?? false}
        loading={loading}
        // Not heard, it is full of color, as the one that sends.
        full={unheard && !idle}
        disabled={idle}
        onClick={(event) => {
          focusPlay(event);
          toggle();
        }}
      />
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
        <div className="wave" onClick={focusPlay}>
          <Track
            time={time}
            length={length}
            disabled={!playing || loading}
            onStart={(time) => player.playFrom(files, message, next, time)}
            // After a drag to the end, the next audio has the player.
            onSeek={(time) => player.of(account, key) && player.seek(time)}
          >
            <Ribbon
              levels={levels}
              part={partOf(time)}
              playing={playing?.playing && !loading && shown ? now : null}
            />
          </Track>
        </div>
      )}
      <Clock time={time} length={length} voice={voice} playing={playing} />
      {voice ? (
        <ToWords message={message} audio={file} />
      ) : (
        <span className="kind">
          <Icon name="song" />
        </span>
      )}
    </div>
  );
}
