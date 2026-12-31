import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Message } from '../conversation/message.ts';
import { SaveFile } from '../media/Document.tsx';
import { fileNameOf, isPdf } from '../media/look.ts';
import {
  Arriving,
  Failure,
  closeOver,
  useFile,
  useScene,
} from '../media/scene.tsx';
import { Frame } from './Frame.tsx';
import { smallOf } from './grow.ts';
import type { Trouble } from './pdf/book.ts';
import { Plain } from './Plain.tsx';
import { Whole } from './Whole.tsx';

/** What draws a PDF is large, and in a file of its own: it comes with the first one that opens. */
const load = () => import('./pdf/Pages.tsx');

const words: Record<Trouble, string> = {
  locked: 'Este PDF pede uma senha.',
  broken: 'O PDF não abriu.',
};

/** What is read, over the app. */
export function Reading({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const { go, apart } = useScene();
  const pdf = isPdf(message.media!);
  const name = fileNameOf(message.media!);
  return (
    <Frame
      name={name}
      className={pdf ? 'reading pdf' : 'reading'}
      title={
        <span className="file" dir="auto">
          {name}
        </span>
      }
      save={<SaveFile message={message} />}
      small={() => smallOf(message.key, apart)}
      onGo={() => go(message.id!)}
      onClose={onClose}
    >
      {pdf ? <Book message={message} /> : <Plain message={message} />}
    </Frame>
  );
}

/** Where the small pages fit beside the others: a window that shows the list and a chat. */
const wide = matchMedia('(min-width: 761px)');
const onWide = (listener: () => void): (() => void) => {
  wide.addEventListener('change', listener);
  return () => wide.removeEventListener('change', listener);
};

/** A PDF, once it is here. */
export function Book({ message }: { message: Message }) {
  const { files, messages, takeOut } = useScene();
  const file = useFile(message, 'pdf', true);
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof load>> | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const isWide = useSyncExternalStore(onWide, () => wide.matches);
  /** The room of the small pages, so that the page comes where the blank one is. */
  const beside = isWide && message.media!.pages !== 1 && (
    <div className="leaves" style={{ width: 'var(--leaves-width)' }} />
  );
  useEffect(() => {
    load().then(setPdf, () => setTrouble('broken'));
  }, []);
  return file?.state === 'failed' ? (
    <Failure
      failed={file}
      onRetry={(reupload) => files.retry(message.key, reupload)}
    />
  ) : trouble ? (
    <div className="trouble">
      <span role="status">{words[trouble]}</span>
      <Whole message={message} />
    </div>
  ) : (
    <>
      <div
        className="blank"
        style={
          beside
            ? {
                left: 'var(--leaves-width)',
                // Between the arrows, where there are other files.
                maxWidth: `calc(100% - var(--leaves-width) - 2 * ${takeOut && messages().length > 1 ? '(var(--chip) + 3 * var(--space-large))' : 'var(--space-large)'})`,
              }
            : {}
        }
      />
      {pdf && file?.state === 'held' ? (
        <pdf.Pages
          blob={file.blob}
          isWide={isWide}
          beside={beside}
          onTrouble={setTrouble}
        />
      ) : (
        <>
          {beside}
          <Arriving
            arrived={file?.state === 'waiting' ? file.arrived : 0}
            message={message}
            onCancel={closeOver}
          />
        </>
      )}
    </>
  );
}
