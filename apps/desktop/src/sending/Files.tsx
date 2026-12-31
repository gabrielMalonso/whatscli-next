import { useState } from 'react';
import { flushSync } from 'react-dom';
import { size } from '../conversation/message.ts';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import { Paper } from '../media/Card.tsx';
import { duration, paperOf } from '../media/look.ts';
import { useViewer } from '../viewer/ready.ts';
import { mediaOf, opens } from './attached.ts';
import type { Attached } from './attached.ts';
import type { Shipping, Tray } from './shipping.ts';
import './sending.css';

const names = {
  image: ['foto', 'fotos'],
  video: ['vídeo', 'vídeos'],
  audio: ['áudio', 'áudios'],
  document: ['documento', 'documentos'],
} as const;
const together = new Intl.ListFormat('pt-BR');

const summary = ({ items }: Tray): string =>
  together.format(
    Object.entries(names).flatMap(([kind, [one, many]]) => {
      const count = items.filter((file) => file.kind === kind).length;
      return count ? [`${count} ${count === 1 ? one : many}`] : [];
    }),
  );

const measures = ({ seconds, blob }: Attached): string =>
  [seconds !== null && duration(seconds), size(blob.size)]
    .filter(Boolean)
    .join(' · ');

/** One file, with what the person should know before sending it. */
function One({
  file,
  onShow,
  onRemove,
}: {
  file: Attached;
  onShow: () => void;
  onRemove: () => void;
}) {
  const { kind, name, picture, note, place, seconds } = file;
  const media = mediaOf(file);
  const body = picture ? (
    <>
      <img draggable={false} src={picture.url} alt="" />
      {kind === 'video' && (
        <span className="length">
          <Icon name="play" /> {seconds !== null && duration(seconds)}
        </span>
      )}
    </>
  ) : (
    <>
      {kind === 'audio' ? <Icon name="audio" /> : <Paper media={media} />}
      <span className="about">
        <span className="file" dir="auto">
          {kind === 'audio' ? name : paperOf(media).name}
        </span>
        <span className="size">{measures(file)}</span>
      </span>
    </>
  );
  return (
    <li className={picture ? 'one' : 'one sheet'} title={name}>
      {opens(file) ? (
        <button
          type="button"
          className="look"
          aria-label={`Ver ${name}`}
          onClick={onShow}
        >
          {body}
        </button>
      ) : (
        body
      )}
      {note && (
        <span className="risk" title={note}>
          <Icon name={place ? 'place' : 'info'} label={note} />
        </span>
      )}
      <button
        type="button"
        className="take-out only-icon"
        aria-label={`Tirar ${name}`}
        title="Tirar"
        // The text box keeps the keyboard.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onRemove}
      >
        <Icon name="close" />
      </button>
    </li>
  );
}

/** What was chosen for a chat, inside its text box, before anything leaves. */
export function Files({
  tray,
  shipping,
  jid,
  onGone,
}: {
  tray: Tray;
  shipping: Shipping;
  jid: string;
  /** What had the keyboard is gone. */
  onGone: () => void;
}) {
  const [shown, show] = useState<string | null>(null);
  const viewer = useViewer();
  const { items, preparing } = tray;
  const remove = (id: string) => {
    shipping.remove(jid, id);
    onGone();
  };
  const places = items.filter(({ place }) => place).length;
  return (
    <>
      <ul
        className="files"
        id="files"
        aria-label={preparing ? 'Preparando…' : `Vai junto: ${summary(tray)}`}
      >
        {items.map((file) => (
          <One
            key={file.id}
            file={file}
            // Now, so that a video has its player while the click lasts.
            onShow={() => flushSync(() => show(file.id))}
            onRemove={() => remove(file.id)}
          />
        ))}
        {preparing > 0 && (
          <li className="one waits" role="status" aria-label="Preparando…">
            {preparing > 1 && preparing}
          </li>
        )}
        {items.length > 3 && (
          <li>
            <IconButton
              className="one only-icon"
              name="Tirar todos"
              icon="trash"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                shipping.empty(jid);
                onGone();
              }}
            />
          </li>
        )}
      </ul>
      {places > 0 && (
        // A risk is said in words. Which files they are, the same icon says.
        <p className="place">
          <Icon name="place" />
          {places === 1
            ? 'Vai inteiro: pode levar o lugar onde foi feito.'
            : `${places} vão inteiros: podem levar o lugar onde foram feitos.`}
        </p>
      )}
      {shown !== null && viewer && (
        <viewer.Waiting
          items={items}
          blobOf={(id) =>
            shipping.tray(jid)!.items.find((file) => file.id === id)!.blob
          }
          onTakeOut={remove}
        >
          <viewer.Viewer
            first={shown}
            onClose={() => {
              show(null);
              onGone();
            }}
          />
        </viewer.Waiting>
      )}
    </>
  );
}
