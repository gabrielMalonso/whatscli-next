import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cancelMedia, openDocument, saveMedia } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Card, End } from './Card.tsx';
import { fileNameOf, inPlace, isPdf } from './look.ts';
import { Saves } from './saves.ts';
import {
  Arriving,
  Failure,
  canRetry,
  closeOver,
  useFile,
  useScene,
} from './scene.tsx';

const saves = new Saves(saveMedia, cancelMedia);

function useSave(message: Message) {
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
  return {
    save,
    start,
    cancel: () => saves.cancel(account, message),
    able: connected && !(save?.state === 'failed' && !canRetry(save)),
  };
}

/** The arrow that saves, and in its place how that goes. Under it, why it could not. */
export function SaveFile({ message }: { message: Message }) {
  const { save, start, cancel, able } = useSave(message);
  const media = message.media!;
  const what = inPlace(message) === 'video' ? 'o vídeo' : fileNameOf(media);
  return (
    <>
      <End
        going={
          save?.state === 'saving'
            ? {
                label: 'Salvando',
                // The size is said by the sender: it can be wrong, or missing.
                part:
                  save.arrived && media.bytes
                    ? Math.min(1, save.arrived / media.bytes)
                    : null,
              }
            : save?.state === 'writing'
              ? { label: 'Gravando', part: null }
              : null
        }
        done={save?.state === 'saved'}
        button={
          save?.state === 'saving'
            ? {
                name: `Cancelar ${what}`,
                title: 'Cancelar',
                icon: 'close',
                act: cancel,
              }
            : {
                name: `Salvar ${what}`,
                title: 'Salvar',
                icon:
                  save?.state === 'writing' || save?.state === 'saved'
                    ? null
                    : 'save',
                disabled: !able,
                act: () => start(),
              }
        }
      />
      {save?.state === 'failed' && <Failure failed={save} onRetry={start} />}
    </>
  );
}

/** What it is. A click opens a PDF and saves the rest: nothing comes before it. */
export function Document({
  message,
  about,
}: {
  message: Message;
  /** What else to say after its size. */
  about?: string;
}) {
  const { open } = useScene();
  const { start, able } = useSave(message);
  const media = message.media!;
  const opens = isPdf(media);
  return (
    <Card
      media={media}
      about={about}
      act={
        opens
          ? { verb: 'Abrir', run: () => open(message) }
          : // The arrow does the same, so the keyboard stops only there.
            { verb: 'Salvar', run: () => start(), again: true, disabled: !able }
      }
    >
      <SaveFile message={message} />
    </Card>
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
  const name = fileNameOf(message.media!);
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
        <button
          type="button"
          className="only-icon"
          aria-label="Fechar"
          onClick={closeOver}
        >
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
