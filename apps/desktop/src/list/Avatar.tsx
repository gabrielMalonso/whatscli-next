import { useEffect, useRef, useSyncExternalStore } from 'react';
import { call } from '../bridge.ts';
import { Icon } from './icons.tsx';
import { Pictures } from './pictures.ts';
import { hue, initials } from './text.ts';

export const pictures = new Pictures(call, {
  toUrl: (blob) => URL.createObjectURL(blob),
  dropUrl: (url) => URL.revokeObjectURL(url),
});

const watching = new WeakMap<Element, (seen: boolean) => void>();
const sight = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries)
    watching.get(target)?.(isIntersecting);
});

/** A picture, asked for while `box` is on screen. It is drawn in the box, over what is there. */
export function usePicture(account: string, jid: string) {
  const box = useRef<HTMLSpanElement>(null);
  const url = useSyncExternalStore(pictures.subscribe, () =>
    pictures.url(account, jid),
  );
  useEffect(() => {
    const element = box.current!;
    const { see, release } = pictures.hold(account, jid);
    watching.set(element, see);
    sight.observe(element);
    return () => {
      sight.unobserve(element);
      release();
    };
  }, [account, jid]);
  // Another picture is another element: one must never show the person before.
  const image = url && (
    <img
      key={url}
      src={url}
      alt=""
      draggable={false}
      onError={() => pictures.refuse(account, jid)}
    />
  );
  return { box, image };
}

/**
 * The profile picture. Until it is here, and when there is none, the initials, or who it is when
 * there is no name to take them from.
 */
export function Avatar({
  account,
  jid,
  name,
}: {
  /** The number of the account that sees them: each one can see another picture. */
  account: string;
  jid: string;
  name: string | null;
}) {
  const { box, image } = usePicture(account, jid);
  const letters = name === null ? '' : initials(name);
  return (
    <span ref={box} className={`avatar tone-${hue(jid)}`} aria-hidden="true">
      {letters || <Icon name={jid.endsWith('@g.us') ? 'group' : 'person'} />}
      {image}
    </span>
  );
}
