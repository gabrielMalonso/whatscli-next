import { useSyncExternalStore } from 'react';
import { Icon } from './icons.tsx';
import { waited } from './text.ts';

const minuteMs = 60_000;
/** After this long it stands out. */
const longSeconds = 4 * 3600;

/** Hears each minute while the window shows, and when it shows again. */
export const onMinute = (listener: () => void): (() => void) => {
  const timer = setInterval(() => {
    if (!document.hidden) listener();
  }, minuteMs);
  document.addEventListener('visibilitychange', listener);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', listener);
  };
};
const minute = (): number => Math.floor(Date.now() / minuteMs);

/** For how long the last message of a person has no answer. */
export function Wait({ since }: { since: number }) {
  const now = useSyncExternalStore(onMinute, minute);
  const seconds = Math.max(0, now * 60 - since);
  const [short, words] = waited(seconds);
  return (
    <span
      className={seconds >= longSeconds ? 'wait long' : 'wait'}
      role="img"
      aria-label={words}
      title={words}
    >
      <Icon name="clock" />
      {short}
    </span>
  );
}
