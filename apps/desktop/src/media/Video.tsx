import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Message } from '../conversation/message.ts';
import { size } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { SaveFile } from './Document.tsx';
import { duration, ratioOf } from './look.ts';
import type { Size } from './look.ts';
import {
  Arriving,
  Failure,
  Thumbnail,
  player,
  useFile,
  useNear,
  useScene,
} from './scene.tsx';

/** WebKitGTK refuses some good videos of a few MB, and often takes the same bytes the next time. */
const againAlone = 2;

/** Waits for a click, comes whole, and plays in its place. */
export function Video({ message }: { message: Message }) {
  const { files } = useScene();
  const { key } = message;
  const media = message.media!;
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  // `keep`: asked for, and the person went on reading, so it comes but does not start.
  const [asked, ask] = useState<'no' | 'play' | 'keep'>('no');
  const [broken, setBroken] = useState(false);
  /** Its size as the player found it, when the message does not say. */
  const [found, setFound] = useState<Size | null>(null);
  /** Where it was, in seconds, for coming back to it. */
  const timeRef = useRef(0);
  const file = useFile(message, 'video', asked !== 'no');

  // Out of sight it stops, and its memory can go to something else.
  useEffect(() => {
    if (!near) return;
    return () =>
      ask((now) =>
        now === 'no' || files.get(key)?.state === 'ready' ? 'no' : 'keep',
      );
  }, [near, files, key]);

  const url = near && asked !== 'no' && file?.state === 'ready' && file.url;
  const said = media.width && media.height;
  const style = {
    '--ratio': ratioOf((!said && found) || media),
  } as CSSProperties;
  const { thumbnail, animated, seconds, bytes } = media;
  // At once, so that the player is made during the click.
  const play = () =>
    flushSync(() => {
      setBroken(false);
      ask('play');
    });
  return (
    <div ref={box} className="photo video" style={style}>
      {!url && thumbnail && <Thumbnail base64={thumbnail} />}
      {!broken && (url || asked === 'play') && (
        <Playing
          url={url || null}
          gif={animated}
          start={asked === 'play'}
          timeRef={timeRef}
          onSize={setFound}
          onBroken={() => setBroken(true)}
        />
      )}
      {broken ? (
        <div className="trouble">
          <span role="status">
            {animated ? 'O GIF não abriu.' : 'O vídeo não abriu.'}
          </span>
          <button type="button" onClick={play}>
            Tentar de novo
          </button>
          <SaveFile message={message} />
        </div>
      ) : url ? null : asked === 'no' || file?.state === 'ready' ? (
        <button
          type="button"
          className="start"
          aria-label={animated ? 'Tocar o GIF' : 'Tocar o vídeo'}
          onClick={play}
        >
          <Icon name="play" />
          <span className="size">
            {[
              animated ? 'GIF' : seconds !== null && duration(seconds),
              size(bytes),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </button>
      ) : file?.state === 'failed' ? (
        <Failure
          failed={file}
          onRetry={(reupload) => files.retry(key, reupload)}
        />
      ) : (
        near && (
          <Arriving
            arrived={file?.state === 'waiting' ? file.arrived : 0}
            message={message}
            onCancel={() => ask('no')}
          />
        )
      )}
    </div>
  );
}

/** Plays it, or pauses it. */
export function turn(video: HTMLVideoElement): void {
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}

/** How far an arrow goes, in seconds. */
export const step = 5;

/**
 * The keys of a video that a click gave the keyboard to. WebKit does nothing with them on Linux,
 * and where it does, they would work twice.
 */
function onVideoKey(event: KeyboardEvent<HTMLVideoElement>): void {
  const video = event.currentTarget;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === ' ') {
    // Held, it would start and stop it over and over.
    if (!event.repeat) turn(video);
  } else if (event.key === 'ArrowLeft') video.currentTime -= step;
  else if (event.key === 'ArrowRight') video.currentTime += step;
  else return;
  event.preventDefault();
  event.stopPropagation();
}

/** The player itself, with the controls of the system, or with none for who has a `videoRef`. */
export function Playing({
  url,
  gif,
  start,
  timeRef,
  videoRef,
  onPlaying,
  onSize,
  onBroken,
}: {
  /** Null while the file comes. */
  url: string | null;
  gif: boolean;
  start: boolean;
  timeRef: { current: number };
  /** Of who has controls of its own, and the keys with them. */
  videoRef?: RefObject<HTMLVideoElement | null>;
  onPlaying?: (playing: boolean) => void;
  onSize: (size: Size) => void;
  onBroken: () => void;
}) {
  /** Tab goes on to the controls, and there the keys are theirs. */
  const clicked = useRef(false);
  const refused = useRef(0);
  const bare = gif || videoRef !== undefined;
  const hold = useCallback(
    (video: HTMLVideoElement) => {
      if (videoRef) videoRef.current = video;
      video.muted = gif;
      if (url === null) {
        // On Linux WebKit may refuse to start a video with sound, unless its player loaded during
        // a click. The file comes later.
        video.load();
        return () => {};
      }
      video.src = url;
      // Before it plays: later, it would be heard from its start for an instant.
      video.currentTime = timeRef.current;
      // The button that started it had the keyboard, and is gone. Who went on to write keeps it,
      // and so does a selected text, which the focus would clear.
      if (
        start &&
        !bare &&
        document.activeElement?.matches('body, .area') &&
        getSelection()?.isCollapsed !== false
      ) {
        video.focus({ preventScroll: true });
        clicked.current = document.activeElement === video;
      }
      return () => {
        player.forget(video);
        // Without this, WebKit keeps the decoder until it next cleans up.
        video.removeAttribute('src');
        video.load();
      };
    },
    [url, gif, bare, start, timeRef, videoRef],
  );
  const refuse = (video: HTMLVideoElement) => {
    if (!video.hasAttribute('src')) return;
    // In the same element: a new one, so long after the click, would not start by itself.
    if (refused.current++ < againAlone) video.src = url!;
    else onBroken();
  };
  return (
    <video
      ref={hold}
      hidden={url === null}
      aria-label={gif ? 'GIF' : 'Vídeo'}
      autoPlay={start}
      onKeyDownCapture={(event) => {
        if (event.key === 'Tab') clicked.current = false;
        else if (clicked.current) onVideoKey(event);
      }}
      onBlur={(event) => {
        // Not when it is the window that lost the keyboard: it comes back to the video.
        if (document.activeElement !== event.currentTarget)
          clicked.current = false;
      }}
      loop={gif}
      controls={!bare}
      // Without those, it would not take the keyboard.
      tabIndex={videoRef && !gif ? -1 : undefined}
      playsInline
      // Neither to another screen of the house nor to a file of its own.
      disableRemotePlayback
      controlsList="nodownload noremoteplayback"
      onLoadedMetadata={(event) => {
        // Only ahead: WebKit can tell this when it already plays, and it would go back.
        const video = event.currentTarget;
        if (timeRef.current > video.currentTime)
          video.currentTime = timeRef.current;
        onSize({ width: video.videoWidth, height: video.videoHeight });
      }}
      onTimeUpdate={(event) => {
        // Loading it again tells of 0 before anything is there.
        const { readyState, currentTime } = event.currentTarget;
        if (readyState) timeRef.current = currentTime;
      }}
      onEnded={() => {
        timeRef.current = 0;
      }}
      onPlay={(event) => {
        if (!gif) player.give(event.currentTarget);
        onPlaying?.(true);
      }}
      onPause={() => onPlaying?.(false)}
      onClick={(event) => {
        const video = event.currentTarget;
        if (bare) turn(video);
        if (gif) return;
        // On a Mac a click leaves the keyboard with the messages.
        video.focus({ preventScroll: true });
        clicked.current = !bare;
      }}
      onError={(event) => refuse(event.currentTarget)}
      onStalled={(event) => {
        // A busy WebKitGTK can tell only this of what it refuses. All of the file is here, so
        // nothing more would come.
        if (!event.currentTarget.readyState) refuse(event.currentTarget);
      }}
    />
  );
}
