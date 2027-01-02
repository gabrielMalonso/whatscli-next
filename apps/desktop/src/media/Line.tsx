import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { leave } from '../motion.ts';
import './line.css';

/** How something on its way goes. */
export type Going = {
  label: string;
  /** The same in words, with how much of it. */
  said: string;
  /** How much of it, from 0 to 1. */
  part: number;
  /** Nobody knows how much is left, or for how long. */
  waits?: boolean;
};

/**
 * A thin line, along the lower edge of the nearest box that has a place of its own, or inside a
 * photo. It fills, and while something only waits a light runs along it.
 */
export function Line({
  going: { label, said, part, waits },
}: {
  going: Going;
}) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const { current } = line;
    const parent = current!.parentElement!;
    // What stands over a photo goes with its line, which then fades in the photo.
    const box =
      (parent.matches('.arriving') && parent.closest('.photo, .frame')) ||
      parent;
    // Nothing moves out of sight.
    const seen = new IntersectionObserver((entries) =>
      current!.toggleAttribute('data-seen', entries.at(-1)!.isIntersecting),
    );
    seen.observe(current!);
    return () => {
      seen.disconnect();
      leave(current!, current!.className, undefined, box);
    };
  }, []);
  return (
    <span
      ref={line}
      className={waits ? 'going waits' : 'going'}
      role="progressbar"
      aria-label={label}
      aria-valuenow={waits ? undefined : Math.round(part * 100)}
      aria-valuetext={waits ? undefined : said}
    >
      <i style={{ transform: `scaleX(${part})` }} />
    </span>
  );
}

/** What a click says of how it was done. */
export type Press = MouseEvent<HTMLElement>;

/** One button, and the line of what it started, then a tick. The button stays the same, so the keyboard stays on it. */
export function End({
  going,
  done,
  button,
}: {
  going?: Going | null;
  done?: boolean;
  button?: {
    /** Its name says of which file; its title only what it does. */
    name: string;
    title: string;
    icon: IconName | null;
    act: (event: Press) => void;
    disabled?: boolean;
  };
}) {
  return (
    <span className="end">
      {button && (
        <button
          type="button"
          className="only-icon"
          aria-label={button.name}
          title={button.title}
          disabled={button.disabled}
          onClick={button.act}
        >
          {button.icon && <Icon name={button.icon} />}
        </button>
      )}
      {going && <Line going={going} />}
      {done && (
        <span className="done" role="status" aria-label="Baixado">
          <Icon name="sent" />
        </span>
      )}
    </span>
  );
}

/** Over a photo, a video or a page that is on its way: the line, and the X in its corner. */
export function Over({
  going,
  style,
  onCancel,
}: {
  /** Null without a connection, which is said in words. */
  going: Going | null;
  style?: CSSProperties | undefined;
  onCancel?: ((event: Press) => void) | undefined;
}) {
  return (
    <span className="arriving" title={going?.said} style={style}>
      {going ? (
        <Line going={going} />
      ) : (
        <span className="trouble">Aguardando a conexão da conta</span>
      )}
      {onCancel && (
        <End
          button={{
            name: 'Cancelar',
            title: 'Cancelar',
            icon: 'close',
            act: onCancel,
          }}
        />
      )}
    </span>
  );
}
