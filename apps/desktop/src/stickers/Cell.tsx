import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { Icon } from '../list/icons.tsx';
import type { Files } from '../media/files.ts';
import { canRetry } from '../media/scene.tsx';
import type { Look } from './favoring.ts';
import { Heart } from './Heart.tsx';
import type { Sticker } from './shelf.ts';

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

/** One sticker to send, with its heart. Its file comes when it is near what is seen. */
export function Cell({
  sticker: { sha256, animated, label },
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
  onSend: (sha256: string, url: string, picture: Element) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  /** The mouse, or the keyboard, is on it. */
  const [on, setOn] = useState(false);
  /** What moves is drawn, so the still one can go: until then there would be nothing. */
  const [plays, setPlays] = useState(false);
  const leave = () => {
    setOn(false);
    setPlays(false);
  };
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
  const retry = failed && canRetry(failed);
  const name = label ?? `Figurinha ${place + 1}`;
  const says = retry
    ? `${name}: não veio. Tentar de novo`
    : failed || broken
      ? `${name}: não está disponível`
      : `Enviar ${label ? `figurinha: ${label}` : name.toLowerCase()}`;
  return (
    <div
      ref={box}
      className={out ? 'keeps out' : 'keeps'}
      onPointerEnter={() => setOn(true)}
      onPointerLeave={leave}
      onFocus={() => setOn(true)}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) leave();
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
            onSend(sha256, url, currentTarget.firstElementChild!);
          else if (retry) files.retry(sha256, failed.code === 'MEDIA_EXPIRED');
        }}
      >
        {url && animated && (
          <Still url={url} hidden={on && plays} onBroken={breaks} />
        )}
        {url && (!animated || on) && (
          <img
            src={url}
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
    </div>
  );
}
