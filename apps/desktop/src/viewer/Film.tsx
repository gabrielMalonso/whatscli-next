import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import { SaveFile } from '../media/Document.tsx';
import { duration } from '../media/look.ts';
import type { Size } from '../media/look.ts';
import {
  Arriving,
  Failure,
  Thumbnail,
  useFile,
  useScene,
} from '../media/scene.tsx';
import { Playing, step, turn } from '../media/Video.tsx';

/** What the person does with an open video from outside of it. */
export type Reel = { play: () => void };

/** One video over the app, with controls of the app's own below it. A GIF has none. */
export function Film({
  message,
  start,
  moved,
  playing,
  onPlaying,
  reelRef,
  tabbedRef,
  caption,
}: {
  message: Message;
  /** The click was already made. */
  start: boolean;
  moved: string | null;
  playing: boolean;
  onPlaying: (playing: boolean) => void;
  reelRef: RefObject<Reel | null>;
  tabbedRef: RefObject<boolean>;
  caption: ReactNode;
}) {
  const { files } = useScene();
  const { key } = message;
  const media = message.media!;
  const { thumbnail, animated, seconds, bytes } = media;
  const [asked, ask] = useState(start);
  const [broken, setBroken] = useState(false);
  /** Its size as the player found it, which is the one that counts. */
  const [found, setFound] = useState<Size | null>(null);
  const [silent, silence] = useState(false);
  const all = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  /** Where it is, in seconds, for a new try. */
  const timeRef = useRef(0);
  const file = useFile(message, 'video', asked);
  const url = asked && file?.state === 'ready' ? file.url : null;
  const full = useFull(all, videoRef);

  // At once, so that the player is made during the click.
  const begin = () =>
    flushSync(() => {
      setBroken(false);
      ask(true);
    });
  const toggle = () => {
    if (!asked || broken) begin();
    else if (url) turn(videoRef.current!);
  };
  const play = () => {
    if (!playing) toggle();
  };
  useEffect(() => {
    reelRef.current = { play };
    // Before the arrows, which go to another one: see `Viewer`.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)
        return;
      const viewer = all.current!.closest('dialog')!;
      const { target, key } = event;
      if (!(target instanceof Element)) return;
      if (target !== document.body && !viewer.contains(target)) return;
      if (key === ' ') {
        // One that Tab went to does what it says.
        if (tabbedRef.current && target.matches('button')) return;
        // Held, it would start and stop it over and over.
        if (!event.repeat) toggle();
      } else if (
        /^Arrow(Left|Right)$/.test(key) &&
        (document.fullscreenElement || target.matches('video, .seek'))
      ) {
        if (url)
          videoRef.current!.currentTime += key === 'ArrowLeft' ? -step : step;
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      reelRef.current = null;
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  });
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = animated || silent;
  });

  const { width, height } = found ?? media;
  const style = {
    '--ratio': width && height ? width / height : 16 / 9,
  } as CSSProperties;
  return (
    <div ref={all} className="film">
      <figure data-moved={moved} tabIndex={-1}>
        <div className="room">
          <div className="frame sized video" style={style}>
            {!found && thumbnail && (
              <>
                <Thumbnail base64={thumbnail} />
                <Thumbnail base64={thumbnail} />
              </>
            )}
            {asked && !broken && (
              <Playing
                url={url}
                gif={animated}
                start
                timeRef={timeRef}
                videoRef={videoRef}
                onPlaying={onPlaying}
                onSize={setFound}
                onBroken={() => {
                  setBroken(true);
                  onPlaying(false);
                }}
              />
            )}
            {broken ? (
              <div className="trouble">
                <span role="status">
                  {animated ? 'O GIF não abriu.' : 'O vídeo não abriu.'}
                </span>
                <button type="button" onClick={begin}>
                  Tentar de novo
                </button>
                <SaveFile message={message} />
              </div>
            ) : url ? null : !asked ? (
              <button
                type="button"
                className="start"
                aria-label={animated ? 'Tocar o GIF' : 'Tocar o vídeo'}
                onClick={begin}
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
              <Arriving
                arrived={file?.state === 'waiting' ? file.arrived : 0}
                message={message}
                onCancel={() => ask(false)}
              />
            )}
          </div>
        </div>
        {caption}
      </figure>
      {!animated && (
        <div className="bar" role="group" aria-label="Vídeo">
          <IconButton
            name={playing ? 'Pausar' : 'Tocar'}
            icon={playing ? 'pause' : 'play'}
            className="turn only-icon"
            disabled={asked && file?.state === 'failed'}
            onClick={toggle}
          />
          <Seek
            // Another element, or another file in it.
            key={`${broken} ${url}`}
            videoRef={videoRef}
            here={url !== null && !broken}
            playing={playing}
            seconds={seconds ?? 0}
          />
          <IconButton
            name={silent ? 'Ligar o som' : 'Tirar o som'}
            icon={silent ? 'silent' : 'sound'}
            onClick={() => silence(!silent)}
          />
          <IconButton
            name={full.is ? 'Sair da tela cheia' : 'Tela cheia'}
            icon="full"
            disabled={!url || broken}
            onClick={full.toggle}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The video and its bar on all of the screen. Esc only leaves that. The video has the keyboard
 * there, so the arrows stay in it.
 */
function useFull(
  all: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
) {
  const [is, set] = useState(false);
  useEffect(() => {
    const viewer = all.current!.closest('dialog')!;
    const listening = new AbortController();
    const { signal } = listening;
    const onChange = () => {
      const now = document.fullscreenElement === all.current;
      set(now);
      const next = now
        ? videoRef.current
        : all.current?.querySelector('figure');
      next?.focus({ preventScroll: true });
    };
    document.addEventListener('fullscreenchange', onChange, { signal });
    // Before the viewer itself, which closes. WebKit may keep the key for itself.
    const onCancel = (event: Event) => {
      if (!document.fullscreenElement) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void document.exitFullscreen();
    };
    viewer.addEventListener('cancel', onCancel, { signal, capture: true });
    return () => listening.abort();
  }, [all, videoRef]);
  return {
    is,
    toggle: () => {
      const going = is
        ? document.exitFullscreen()
        : all.current!.requestFullscreen();
      // Refused, all stays as it is.
      going.catch(() => {});
    },
  };
}

/** Where it is, a line to go elsewhere, and how long it is. */
function Seek({
  videoRef,
  here,
  playing,
  seconds,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Whether there is something to go through. */
  here: boolean;
  playing: boolean;
  /** As the sender says, until the player knows. */
  seconds: number;
}) {
  const [length, setLength] = useState(seconds);
  const now = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLInputElement>(null);
  // Written straight, so that nothing is rendered again while it plays.
  useEffect(() => {
    const video = videoRef.current;
    if (!here || !video) return;
    let next = 0;
    const draw = () => {
      const { currentTime, duration: whole } = video;
      const slider = line.current!;
      slider.ariaValueText = now.current!.textContent = duration(currentTime);
      if (!Number.isFinite(whole) || !whole) return;
      setLength(whole);
      slider.max = String(whole);
      slider.value = String(currentTime);
      slider.style.setProperty('--part', String(currentTime / whole));
    };
    const follow = () => {
      draw();
      next = requestAnimationFrame(follow);
    };
    if (playing) follow();
    else draw();
    const events = ['durationchange', 'seeking', 'timeupdate'];
    for (const event of events) video.addEventListener(event, draw);
    return () => {
      cancelAnimationFrame(next);
      for (const event of events) video.removeEventListener(event, draw);
    };
  }, [videoRef, here, playing]);
  return (
    <>
      <span ref={now} className="time">
        0:00
      </span>
      <input
        ref={line}
        type="range"
        className="seek"
        aria-label="Posição no vídeo"
        aria-valuetext="0:00"
        min={0}
        max={length || 1}
        step="any"
        defaultValue={0}
        disabled={!here}
        onPointerDown={(event) =>
          // On a Mac a click does not give it the keyboard.
          event.currentTarget.focus({ preventScroll: true })
        }
        onInput={(event) => {
          videoRef.current!.currentTime = event.currentTarget.valueAsNumber;
        }}
      />
      <span className="time">{length > 0 && duration(length)}</span>
    </>
  );
}
