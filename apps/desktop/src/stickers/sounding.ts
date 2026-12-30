import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import type { Files } from '../media/files.ts';
import { player } from '../media/scene.tsx';
import type { State } from './Speaker.tsx';

/** What the sound of a sticker is called among the files that have its picture. */
export const soundKey = (key: string): string => `${key} sound`;

let turns = 0;

/** The same picture, which begins to move only when it is drawn, once it can be drawn at once. */
function again(url: string) {
  // The web view keeps one clock for each address, so another one begins again.
  const picture = new Image();
  picture.src = `${url}#${++turns}`;
  const ready = new Promise<void>((over) => {
    const done = () => over();
    // WebKit refuses to decode one that did not load yet.
    picture.onload = () => void picture.decode().then(done, done);
    picture.onerror = done;
  });
  return { picture: picture.src, ready };
}

/** Why there is no sound, in few words. */
function whyNot(files: Files, key: string): string | null {
  if (player.isBroken(key)) return 'O som não toca aqui';
  const file = files.get(soundKey(key));
  if (file?.state !== 'failed') return null;
  return ['MEDIA_EXPIRED', 'MEDIA_GONE'].includes(file.code)
    ? 'O som não existe mais'
    : 'O som não veio';
}

/**
 * Plays a sticker that has a sound: its picture begins again as the sound begins, because they are
 * two files with no clock in common. What is not seen is not heard either: the web view stops the
 * picture there, and it would come back out of time.
 */
export function useSounding(
  key: string,
  files: Files,
  want: () => () => void,
  /** The picture, once it is here. */
  url: string | null,
  box: RefObject<HTMLElement | null>,
) {
  const playing = useSyncExternalStore(player.subscribe, () =>
    player.of(files.account, key),
  );
  const trouble = useSyncExternalStore(
    useCallback(
      (listener) => {
        const leave = [files.subscribe(listener), player.subscribe(listener)];
        return () => leave.forEach((stop) => stop());
      },
      [files],
    ),
    () => whyNot(files, key),
  );
  /** Only who asked for the sound is told that there is none. */
  const [asked, setAsked] = useState(false);
  /** The picture that began last goes on after its sound. */
  const [last, setLast] = useState<string | null>(null);
  if (playing?.begun && playing.picture !== last) setLast(playing.picture);
  const on = playing !== null;
  useEffect(() => {
    if (!on) return;
    const stop = () => player.of(files.account, key) && player.stop();
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)!.isIntersecting) stop();
    });
    observer.observe(box.current!);
    const onHide = () => document.hidden && stop();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [on, files, key, box]);
  // It leaves the page, as when the panel closes.
  useEffect(
    () => () => void (player.of(files.account, key) && player.stop()),
    [files, key],
  );
  const state: State = playing
    ? playing.begun
      ? 'sounds'
      : 'waits'
    : asked && trouble
      ? 'fails'
      : 'still';
  return {
    state,
    trouble: state === 'fails' ? trouble : null,
    url: url && last?.startsWith(`${url}#`) ? last : url,
    toggle: () => {
      if (playing) return player.stop();
      if (!url) return;
      setAsked(true);
      files.retry(soundKey(key), false);
      const file = soundKey(key);
      player.playShort({ key, files, file, want, ...again(url) });
    },
  };
}
