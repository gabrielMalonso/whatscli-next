import { useEffect, useState } from 'react';
import type { Message } from '../conversation/message.ts';
import { SaveFile } from '../media/Document.tsx';
import { fileNameOf } from '../media/look.ts';
import {
  Arriving,
  Failure,
  closeOver,
  useFile,
  useScene,
} from '../media/scene.tsx';
import { Frame } from './Frame.tsx';
import type { Trouble } from './pdf/book.ts';

/** What draws a PDF is large, and in a file of its own: it comes with the first one that opens. */
const load = () => import('./pdf/Pages.tsx');

const words: Record<Trouble, string> = {
  locked: 'Este PDF pede uma senha.',
  broken: 'O PDF não abriu.',
};

/** A PDF over the app. */
export function Reading({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const { files, go } = useScene();
  const file = useFile(message, 'pdf', true);
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof load>> | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  useEffect(() => {
    load().then(setPdf, () => setTrouble('broken'));
  }, []);
  const name = fileNameOf(message.media!);
  return (
    <Frame
      name={name}
      className="reading pdf"
      title={
        <span className="file" dir="auto">
          {name}
        </span>
      }
      save={<SaveFile message={message} />}
      onGo={() => go(message.id!)}
      onClose={onClose}
    >
      {file?.state === 'failed' ? (
        <Failure
          failed={file}
          onRetry={(reupload) => files.retry(message.key, reupload)}
        />
      ) : trouble ? (
        <div className="trouble">
          <span role="status">{words[trouble]}</span>
          <SaveFile message={message} />
        </div>
      ) : pdf && file?.state === 'ready' ? (
        <pdf.Pages blob={file.blob} onTrouble={setTrouble} />
      ) : (
        <Arriving
          arrived={file?.state === 'waiting' ? file.arrived : 0}
          message={message}
          onCancel={closeOver}
        />
      )}
    </Frame>
  );
}
