import { useState } from 'react';
import type { ReactNode } from 'react';
import { size } from '../conversation/message.ts';
import type { MediaInfo } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { fileNameOf, paperOf } from './look.ts';
import type { PaperKind } from './look.ts';
import { Thumbnail } from './scene.tsx';
import './paper.css';

/** What a click says of how it was done. */
export type Press = { altKey: boolean; detail: number };

/** What is drawn on a page, over the band with its type. */
const drawings: Record<PaperKind, string> = {
  pdf: 'M7 10h16M7 17h26M7 24h21',
  text: 'M7 10h26M7 17h26M7 24h15',
  sheet: 'M7 8h26v18H7zM7 14h26M7 20h26M16 8v18',
  slides: 'M7 8h26v18H7zM14 21v-4M20 21v-8M26 21v-6',
  archive: 'M20 4v2M20 9v2M20 14v2M16.5 20h7v6h-7z',
  image: 'M7 25l8-9 6 6 4-4 8 7M27 11h.01',
  other: 'M7 10h16M7 17h10',
};

/**
 * Its first page, when the message brought one, or a drawn one: the same size, so nothing moves.
 * Only a PDF goes without the band, as in `paperOf`: a picture proves nothing about a file.
 */
export function Paper({ media }: { media: MediaInfo }) {
  const { kind, label, name } = paperOf(media);
  const [broken, setBroken] = useState(false);
  const shown = media.thumbnail && !broken ? media.thumbnail : null;
  const plain = shown && kind === 'pdf' && name !== fileNameOf(media);
  return (
    <span className={`paper paper-${kind} ${shown ? '' : 'drawn'}`}>
      {shown ? (
        <Thumbnail base64={shown} onError={() => setBroken(true)} />
      ) : (
        <svg viewBox="0 0 40 50" aria-hidden>
          <path d={drawings[kind]} />
        </svg>
      )}
      {!plain && <b>{label}</b>}
    </span>
  );
}

/** A file in the conversation. `children` stand at its end, apart from what a click on it does. */
export function Card({
  media,
  about,
  act,
  children,
}: {
  media: MediaInfo;
  /** What else to say after its size. */
  about?: string | undefined;
  act?: {
    verb: string;
    run: (event: Press) => void;
    /** Whether what is at the end does the same. */
    again?: boolean;
    disabled?: boolean;
  };
  children?: ReactNode;
}) {
  const { pages } = media;
  const whole = fileNameOf(media);
  const details = (page: string, more: string) =>
    [
      pages !== null && `${pages} ${pages === 1 ? page : more}`,
      size(media.bytes),
      about,
    ].filter(Boolean);
  const inside = (
    <>
      <Paper media={media} />
      <span className="named">
        <span className="file" dir="auto">
          <span className="selectable">{paperOf(media).name}</span>
        </span>
        <span className="size">{details('pág.', 'pág.').join(' · ')}</span>
      </span>
    </>
  );
  return (
    <div className="document" title={whole}>
      {act ? (
        <button
          type="button"
          className="opens"
          aria-label={[
            `${act.verb} ${whole}`,
            ...details('página', 'páginas'),
          ].join(', ')}
          tabIndex={act.again ? -1 : undefined}
          disabled={act.disabled}
          onClick={act.run}
        >
          {inside}
        </button>
      ) : (
        <div className="opens">{inside}</div>
      )}
      {children}
    </div>
  );
}

/**
 * One button, and over it how what it started goes: a ring that fills, or only turns without a
 * `part`, and then a tick. The button stays the same, so the keyboard stays on it.
 */
export function End({
  going,
  done,
  button,
}: {
  going?: { label: string; part: number | null } | null;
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
  const turns = going?.part === null;
  const part = going?.part ?? 0.25;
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
      {going && (
        <span
          className={turns ? 'ring turning' : 'ring'}
          role="progressbar"
          aria-label={going.label}
          aria-valuenow={turns ? undefined : Math.round(part * 100)}
        >
          <svg viewBox="0 0 26 26" aria-hidden>
            <circle cx="13" cy="13" r="11" />
            {part > 0 && (
              <circle
                className="so-far"
                cx="13"
                cy="13"
                r="11"
                pathLength="1"
                strokeDasharray={`${Math.min(1, part)} 1`}
              />
            )}
          </svg>
        </span>
      )}
      {done && (
        <span className="done" role="status" aria-label="Baixado">
          <Icon name="sent" />
        </span>
      )}
    </span>
  );
}
