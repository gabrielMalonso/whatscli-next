import { useEffect, useRef } from 'react';
import { whenLabel } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { sightOf } from '../media/look.ts';
import { Thumbnail } from '../media/scene.tsx';

/** How many are drawn on each side of the open one. Each click brings others. */
const around = 24;

/** The photos and videos that the arrows go through, from the few pixels that came with them. */
export function Others({
  sights,
  at,
  onPick,
}: {
  /** Newest first. */
  sights: readonly Message[];
  at: number;
  onPick: (index: number) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const start = Math.max(0, at - around);
  const shown = sights.slice(start, at + around + 1);
  const key = sights[at]?.key;
  // The open one goes to the middle, as far as there are others beside it.
  useEffect(() => {
    const list = row.current!;
    const here = list.querySelector<HTMLElement>('[aria-current="true"]');
    if (here)
      list.scrollLeft =
        here.offsetLeft - (list.clientWidth - here.offsetWidth) / 2;
  }, [key, shown.length]);
  return (
    <div ref={row} className="others" role="group" aria-label="Fotos e vídeos">
      {shown
        .map((message, index) => {
          const { key, media, timestamp } = message;
          const video = sightOf(message) === 'video';
          return (
            <button
              key={key}
              type="button"
              // The arrows of the keyboard do the same.
              tabIndex={-1}
              aria-label={[
                video ? 'Vídeo' : 'Foto',
                timestamp && whenLabel(timestamp * 1000, new Date()),
              ]
                .filter(Boolean)
                .join(', ')}
              aria-current={start + index === at}
              onClick={() => onPick(start + index)}
            >
              {media!.thumbnail && <Thumbnail base64={media!.thumbnail} />}
              {(video || !media!.thumbnail) && (
                <Icon name={video ? 'play' : 'image'} />
              )}
            </button>
          );
        })
        .reverse()}
    </div>
  );
}
