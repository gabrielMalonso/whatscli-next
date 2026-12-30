import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { Icon } from '../list/icons.tsx';
import type { Files } from '../media/files.ts';
import { canRetry } from '../media/scene.tsx';
import type { Look } from './favoring.ts';
import { Heart } from './Heart.tsx';
import type { Sticker } from './shelf.ts';
import { soundKey, useSounding } from './sounding.ts';
import { Speaker, speakerWords } from './Speaker.tsx';

/** The first picture of a sticker, still. The web view plays every one that is an image. */
function Still({
  url,
  hidden,
  onBroken,
}: {
  url: string;
  hidden: boolean;
  onBroken: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const { current } = canvas;
      if (!current) return;
      const side = Math.round(current.clientWidth * devicePixelRatio);
      const { naturalWidth, naturalHeight } = image;
      const scale = side / Math.max(naturalWidth, naturalHeight);
      const width = naturalWidth * scale;
      const height = naturalHeight * scale;
      current.width = current.height = side;
      current
        .getContext('2d')!
        .drawImage(
          image,
          (side - width) / 2,
          (side - height) / 2,
          width,
          height,
        );
    };
    image.onerror = onBroken;
    image.src = url;
    return () => {
      image.onload = image.onerror = null;
    };
  }, [url, onBroken]);
  return <canvas ref={canvas} className={hidden ? 'away' : undefined} />;
}

/** One sticker to send, with its heart, and its sound to hear. Its file comes when it is near what is seen. */
export function Cell({
  sticker,
  place,
  files,
  grid,
  chosen,
  heart,
  out,
  onHeart,
  onSend,
}: {
  sticker: Sticker;
  place: number;
  files: Files;
  grid: RefObject<HTMLElement | null>;
  /** The one that Tab goes to. */
  chosen: boolean;
  /** Null while nobody knows of the favorites, or with a runtime that cannot change them. */
  heart: Look | null;
  /** It is no longer a favorite, and only keeps its place in their list: it is not sent. */
  out: boolean;
  onHeart: () => void;
  onSend: (sticker: Sticker, url: string, picture: Element) => void;
}) {
  const { sha256, animated, label } = sticker;
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  /** The mouse, or the keyboard, is on it. */
  const [on, setOn] = useState(false);
  /** What moves is drawn, so the still one can go: until then there would be nothing. */
  const [plays, setPlays] = useState(false);
  const [broken, setBroken] = useState(false);
  const [breaks] = useState(() => () => setBroken(true));
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)!.isIntersecting),
      { root: grid.current, rootMargin: '100% 0px' },
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [grid]);
  useEffect(() => {
    if (!near) return;
    // It can be here by now: the files outlive the panel.
    files.retry(sha256, false);
    return files.wantAs(sha256, { sticker: sha256, show: 'image' });
  }, [files, sha256, near]);
  const file = useSyncExternalStore(files.subscribe, () => files.get(sha256));
  const failed = file?.state === 'failed' ? file : null;
  // Not held while it is far, so its address may stop working.
  const url = near && !broken && file?.state === 'ready' ? file.url : null;
  const key = `sticker ${sha256}`;
  const want = () =>
    files.wantAs(soundKey(key), {
      sticker: sha256,
      show: 'audio',
      sound: true,
    });
  const sound = useSounding(key, files, want, url, box);
  // Its sound takes its picture along, also when the mouse goes elsewhere.
  const moves = on || sound.state === 'sounds';
  if (!moves && plays) setPlays(false);
  const retry = failed && canRetry(failed);
  const name = label ?? `Figurinha ${place + 1}`;
  const says = retry
    ? `${name}: não veio. Tentar de novo`
    : failed || broken
      ? `${name}: não está disponível`
      : `Enviar ${label ? `figurinha: ${label}` : name.toLowerCase()}`;
  const hears = speakerWords(
    sound.state,
    sound.trouble,
    label ? `de ${label}` : `da ${name.toLowerCase()}`,
  );
  return (
    <div
      ref={box}
      className={out ? 'keeps out' : 'keeps'}
      onPointerEnter={() => setOn(true)}
      onPointerLeave={() => setOn(false)}
      onFocus={() => setOn(true)}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) setOn(false);
      }}
    >
      <button
        type="button"
        className="cell"
        tabIndex={chosen ? 0 : -1}
        aria-label={says}
        title={retry || failed || broken ? says : name}
        // Only what is seen is sent.
        aria-disabled={out || (!url && !retry)}
        onClick={({ currentTarget }) => {
          if (url && !out)
            onSend(sticker, url, currentTarget.firstElementChild!);
          else if (retry) files.retry(sha256, failed.code === 'MEDIA_EXPIRED');
        }}
      >
        {url && animated && (
          <Still url={url} hidden={moves && plays} onBroken={breaks} />
        )}
        {url && (!animated || moves) && (
          <img
            src={sound.url!}
            alt=""
            draggable={false}
            onLoad={() => setPlays(true)}
            onError={breaks}
          />
        )}
        {!url && (failed || broken) && (
          <Icon name={retry ? 'undo' : 'sticker'} />
        )}
      </button>
      {heart && <Heart look={heart} name={name} onPress={onHeart} />}
      {sticker.sound && url && (
        <button
          type="button"
          className="hears"
          tabIndex={-1}
          aria-label={hears}
          title={hears}
          onClick={sound.toggle}
        >
          <Speaker state={sound.state} trouble={sound.trouble} />
        </button>
      )}
    </div>
  );
}
