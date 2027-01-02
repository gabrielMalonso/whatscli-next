import { useState } from 'react';
import type { ReactNode } from 'react';
import { size } from '../conversation/message.ts';
import type { MediaInfo } from '../conversation/message.ts';
import { fileNameOf, paperOf } from './look.ts';
import type { PaperKind } from './look.ts';
import type { Going } from './Line.tsx';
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
  going,
  children,
}: {
  media: MediaInfo;
  /** How it goes, which is under the mouse with its name. */
  going?: Going | null;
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
    <div className="document" title={going ? `${whole}\n${going.said}` : whole}>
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
