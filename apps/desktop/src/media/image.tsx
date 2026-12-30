import { useState } from 'react';
import type { Message } from '../conversation/message.ts';
import { Pending, Unplayable, useFile, useScene } from './scene.tsx';

/** The image once it is here, or null; and what to show instead. */
export function useImage(message: Message, wanted: boolean) {
  const { files } = useScene();
  const file = useFile(message, 'image', wanted);
  const [broken, setBroken] = useState<string | null>(null);
  // Not held while unwanted, so its address may stop working.
  const url = wanted && file?.state === 'ready' ? file.url : null;
  const failed = url !== null && url === broken;
  return {
    url: failed ? null : url,
    onError: () => setBroken(url),
    // Nothing turns out of sight: far rows would keep the processor busy.
    pending: !wanted ? null : failed ? (
      <Unplayable />
    ) : (
      <Pending
        file={file}
        onRetry={(reupload) => files.retry(message.key, reupload)}
      />
    ),
  };
}
