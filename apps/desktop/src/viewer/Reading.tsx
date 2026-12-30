import { useEffect, useState } from 'react';
import { openDocument } from '../bridge.ts';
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

/** A PDF over the app, in the system's own viewer. */
export function Reading({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const { files, go } = useScene();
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
    <Frame
      name={name}
      className="reading"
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
      ) : url && url === allowed ? (
        <iframe src={url} title={name} />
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
