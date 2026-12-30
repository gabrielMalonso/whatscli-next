import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { openDocument } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Card, End } from './Card.tsx';
import type { Press } from './Card.tsx';
import { canRetry } from './files.ts';
import { fileNameOf, inPlace, isPdf } from './look.ts';
import { downloads, saves } from './downloading.ts';
import { Arriving, Failure, closeOver, useFile, useScene } from './scene.tsx';

function useSave(message: Message) {
  const { account, connected } = useScene();
  const save = useSyncExternalStore(saves.subscribe, () =>
    saves.get(account, message),
  );
  return {
    save,
    /** On a Mac, Option is for the other way to do the same. Two clicks, as on a file, are one. */
    onClick: ({ altKey, detail }: Press) => {
      if (detail < 2) void downloads.start(account, message, { ask: altKey });
    },
    cancel: () => saves.cancel(account, message),
    able: connected && !(save?.state === 'failed' && !canRetry(save)),
  };
}

/** The arrow that downloads, and in its place how that goes. A toast says how it ended. */
export function SaveFile({ message }: { message: Message }) {
  const { save, onClick, cancel, able } = useSave(message);
  const media = message.media!;
  const kind = inPlace(message);
  const what =
    kind === 'photo'
      ? 'a foto'
      : kind === 'video'
        ? 'o vídeo'
        : fileNameOf(media);
  return (
    <End
      going={
        save?.state === 'saving'
          ? {
              label: 'Baixando',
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
              name: `Baixar ${what}`,
              title: 'Baixar',
              icon:
                save?.state === 'writing' || save?.state === 'saved'
                  ? null
                  : 'save',
              disabled: !able,
              act: onClick,
            }
      }
    />
  );
}

/** What it is. A click opens a PDF and downloads the rest: nothing comes before it. */
export function Document({
  message,
  about,
}: {
  message: Message;
  /** What else to say after its size. */
  about?: string;
}) {
  const { open } = useScene();
  const { onClick, able } = useSave(message);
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
            { verb: 'Baixar', run: onClick, again: true, disabled: !able }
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
