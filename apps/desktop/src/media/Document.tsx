import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cancelMedia, openDocument, saveMedia } from '../bridge.ts';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { oneLine } from '../list/text.ts';
import { isPdf, typeOf } from './look.ts';
import { Saves } from './saves.ts';
import { Arriving, Failure, closeOver, useFile, useScene } from './scene.tsx';

const saves = new Saves(saveMedia, cancelMedia);

const nameOf = (message: Message): string =>
  oneLine(message.media!.fileName ?? '') || 'Documento';

/** The button that saves, or how it goes. */
export function SaveFile({ message }: { message: Message }) {
  const { account, connected } = useScene();
  const save = useSyncExternalStore(saves.subscribe, () =>
    saves.get(account, message),
  );
  const start = (reupload = false) => {
    const media = message.media!;
    const plain = isPdf(media)
      ? 'documento.pdf'
      : /^video\/mp4\b/i.test(media.mimetype ?? '')
        ? 'video.mp4'
        : '';
    const name = media.fileName ?? plain;
    void saves.start(account, message, name, reupload);
  };
  if (save?.state === 'saving')
    return (
      <Arriving
        arrived={save.arrived}
        message={message}
        onCancel={() => saves.cancel(account, message)}
      />
    );
  if (save?.state === 'failed')
    return <Failure failed={save} onRetry={start} />;
  return (
    <span className="save">
      {save?.state === 'writing' && <span role="status">Gravando…</span>}
      {save?.state === 'saved' && <span role="status">Salvo</span>}
      <button
        type="button"
        disabled={!connected || (save !== null && save.state !== 'saved')}
        onClick={() => start()}
      >
        <Icon name="save" /> Salvar
      </button>
    </span>
  );
}

/** What it is, and what can be done with it. Nothing comes before a click. */
export function Document({ message }: { message: Message }) {
  const { open } = useScene();
  const media = message.media!;
  const { pages, bytes } = media;
  const details = [
    typeOf(media),
    pages !== null && `${pages} ${pages === 1 ? 'página' : 'páginas'}`,
    size(bytes),
  ].filter(Boolean);
  const name = (
    <span className="file" dir="auto">
      <span className="selectable">{nameOf(message)}</span>
    </span>
  );
  return (
    <div className="document">
      <Icon name="file" label="Documento" />
      {name}
      <span className="size">{details.join(' · ')}</span>
      <div className="actions">
        {isPdf(media) && (
          <button type="button" onClick={() => open(message)}>
            Abrir
          </button>
        )}
        <SaveFile message={message} />
      </div>
    </div>
  );
}

/** A PDF over the window, in the system's own viewer. */
export function DocumentViewer({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const { files } = useScene();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  const file = useFile(message, 'pdf', true);
  const url = file?.state === 'ready' ? file.url : null;
  /** The address that the Rust side lets the frame go to. */
  const [allowed, allow] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    void openDocument(url).then(() => allow(url));
    return () => void openDocument(null);
  }, [url]);
  const name = nameOf(message);
  return (
    <dialog
      ref={dialog}
      className="viewer reading"
      aria-label={name}
      onClose={onClose}
    >
      <header>
        <span className="file" dir="auto">
          {name}
        </span>
        <SaveFile message={message} />
        <button type="button" aria-label="Fechar" onClick={closeOver}>
          <Icon name="close" />
        </button>
      </header>
      {file?.state === 'failed' ? (
        <Failure
          failed={file}
          onRetry={(reupload) => files.retry(message.key, reupload)}
        />
      ) : url && url === allowed ? (
        <iframe src={url} title={name} />
      ) : (
        <Arriving
          arrived={file?.state === 'waiting' ? file.arrived : 0}
          message={message}
          onCancel={() => dialog.current!.close()}
        />
      )}
    </dialog>
  );
}
