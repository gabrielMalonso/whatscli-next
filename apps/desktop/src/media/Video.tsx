import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { MediaInfo, Message } from '../conversation/message.ts';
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

/** What is to play, until a click: how long and how large it is. */
export function Start({
  media: { animated, seconds, bytes },
  onClick,
}: {
  media: MediaInfo;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="start"
      aria-label={animated ? 'Tocar o GIF' : 'Tocar o vídeo'}
      onClick={onClick}
    >
      <Icon name="play" />
      <span className="size">
        {[animated ? 'GIF' : seconds !== null && duration(seconds), size(bytes)]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </button>
  );
}

/** Its still. A click opens it over the app, where it plays. */
export function Video({ message }: { message: Message }) {
  const { open } = useScene();
  const media = message.media!;
  const style = { '--ratio': ratioOf(media) } as CSSProperties;
  return (
    <div className="photo video" style={style}>
      {media.thumbnail && <Thumbnail base64={media.thumbnail} />}
      <Start
        media={media}
        // Now, so that it has its player while the click lasts.
        onClick={() => flushSync(() => open(message))}
      />
    </div>
  );
}

/** Waits for a click, comes whole, and plays in its place, without a sound. */
export function Gif({ message }: { message: Message }) {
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
  const { thumbnail } = media;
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
          gif
          start={asked === 'play'}
          timeRef={timeRef}
          onSize={setFound}
          onBroken={() => setBroken(true)}
        />
      )}
      {broken ? (
        <div className="trouble">
          <span role="status">O GIF não abriu.</span>
          <button type="button" onClick={play}>
            Tentar de novo
          </button>
          <SaveFile message={message} />
        </div>
      ) : url ? null : asked === 'no' || file?.state === 'ready' ? (
        <Start media={media} onClick={play} />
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

/** The player itself, without controls. */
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
  /** Of who has controls for it. */
  videoRef?: RefObject<HTMLVideoElement | null>;
  onPlaying?: (playing: boolean) => void;
  onSize: (size: Size) => void;
  onBroken: () => void;
}) {
  const refused = useRef(0);
  /** It was left further on, and is not there yet. */
  const goesOn = useRef(false);
  const load = useCallback(
    (video: HTMLVideoElement, url: string) => {
      // It waits for its place before it plays. Sent there while it starts, WebKitGTK says that it
      // plays and stays still.
      goesOn.current = timeRef.current > 0;
      video.autoplay = start && !goesOn.current;
      video.src = url;
    },
    [start, timeRef],
  );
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
      load(video, url);
      return () => {
        player.forget(video);
        // Without this, WebKit keeps the decoder until it next cleans up.
        video.removeAttribute('src');
        video.load();
      };
    },
    [url, gif, load, videoRef],
  );
  const refuse = (video: HTMLVideoElement) => {
    if (!video.hasAttribute('src')) return;
    // In the same element: a new one, so long after the click, would not start by itself.
    if (refused.current++ < againAlone) load(video, url!);
    else onBroken();
  };
  return (
    <video
      ref={hold}
      hidden={url === null}
      aria-label={gif ? 'GIF' : 'Vídeo'}
      loop={gif}
      // Without controls of the system, it would not take the keyboard.
      tabIndex={gif ? undefined : -1}
      playsInline
      // Not to another screen of the house.
      disableRemotePlayback
      onLoadedMetadata={(event) => {
        const { videoWidth, videoHeight } = event.currentTarget;
        onSize({ width: videoWidth, height: videoHeight });
      }}
      onCanPlay={(event) => {
        if (goesOn.current) event.currentTarget.currentTime = timeRef.current;
      }}
      onSeeked={(event) => {
        if (!goesOn.current) return;
        goesOn.current = false;
        if (start) void event.currentTarget.play().catch(() => {});
      }}
      onTimeUpdate={(event) => {
        if (goesOn.current) return;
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
        turn(video);
        // On a Mac a click does not give it the keyboard.
        if (!gif) video.focus({ preventScroll: true });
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
