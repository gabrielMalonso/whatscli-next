import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { size } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Paper } from '../media/Card.tsx';
import { duration, paperOf } from '../media/look.ts';
import { closeOver } from '../media/scene.tsx';
import { mediaOf } from './attached.ts';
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

/** A photo as it goes, or the beginning of a video, over the window. */
function Large({ file, onClose }: { file: Attached; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="viewer reading"
      aria-label={file.name}
      onClose={onClose}
      onClick={(event) => {
        if (!(event.target as Element).closest('img, button')) closeOver(event);
      }}
    >
      <header>
        <span className="file" dir="auto">
          {file.name}
        </span>
        <span className="size">{measures(file)}</span>
        <button
          type="button"
          className="only-icon"
          aria-label="Fechar"
          onClick={closeOver}
        >
          <Icon name="close" />
        </button>
      </header>
      <figure>
        <img draggable={false} src={file.picture!.url} alt={file.name} />
      </figure>
    </dialog>
  );
}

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
  const body: ReactNode = picture ? (
    <button
      type="button"
      className="look"
      aria-label={`Ver ${name}`}
      onClick={onShow}
    >
      <img draggable={false} src={picture.url} alt="" />
      {kind === 'video' && (
        <span className="length">
          <Icon name="play" /> {seconds !== null && duration(seconds)}
        </span>
      )}
    </button>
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
      {body}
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
  onRemoved,
}: {
  tray: Tray;
  shipping: Shipping;
  jid: string;
  /** The button that had the keyboard is gone. */
  onRemoved: () => void;
}) {
  const [large, setLarge] = useState<Attached | null>(null);
  const { items, preparing } = tray;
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
            onShow={() => setLarge(file)}
            onRemove={() => {
              shipping.remove(jid, file.id);
              onRemoved();
            }}
          />
        ))}
        {preparing > 0 && (
          <li className="one waits" role="status" aria-label="Preparando…">
            {preparing > 1 && preparing}
          </li>
        )}
        {items.length > 3 && (
          <li>
            <button
              type="button"
              className="one only-icon"
              aria-label="Tirar todos"
              title="Tirar todos"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                shipping.empty(jid);
                onRemoved();
              }}
            >
              <Icon name="trash" />
            </button>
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
      {large && <Large file={large} onClose={() => setLarge(null)} />}
    </>
  );
}
