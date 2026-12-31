import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { typeOf } from '../bridge.ts';
import type { MediaRequest } from '../bridge.ts';
import { asMessage } from '../conversation/outgoing.ts';
import type { Message } from '../conversation/message.ts';
import { Files, failureOf } from '../media/files.ts';
import { SceneContext, goesWhole } from '../media/scene.tsx';
import { recordings } from '../recording/all.ts';
import { opens } from '../sending/attached.ts';
import type { Attached } from '../sending/attached.ts';
import { Viewer } from './Viewer.tsx';

/** How many bytes say what a file is. A text is looked at whole. */
const firstBytes = 16;

/** What leaves, under the type that its own bytes say. Nothing of it is copied. */
async function look(blob: Blob, show: MediaRequest['show']): Promise<Blob> {
  const part = show === 'text' ? blob : blob.slice(0, firstBytes);
  const bytes = await part.arrayBuffer().catch(() => {
    throw {
      code: 'MEDIA_GONE',
      message: 'O arquivo mudou ou não está mais no lugar.',
    };
  });
  try {
    return blob.slice(0, blob.size, await typeOf(show, bytes));
  } catch (error) {
    const { code, reason } = failureOf(error);
    throw { code, message: `${reason} ${goesWhole}` };
  }
}

/** As a message with it would be. Its words are what to know before it leaves. */
const messageOf = (file: Attached): Message => {
  const message = asMessage(
    {
      key: file.id,
      jid: '',
      from: '',
      writtenFor: '',
      joined: false,
      text: file.place ? (file.note ?? '') : '',
      mentions: [],
      quote: null,
      at: 0,
      state: 'waiting',
      messageId: null,
      file,
    },
    '',
  );
  const thumbnail = file.picture?.thumbnail ?? null;
  return {
    ...message,
    id: file.id,
    media: { ...message.media!, thumbnail },
  };
};

const nothing = () => {};

/** The files that wait to be sent, over the app: what leaves, and not what it was made of. */
export function Waiting({
  items,
  first,
  blobOf,
  onTakeOut,
  onClose,
}: {
  items: readonly Attached[];
  first: string;
  /** Finds it also in what was chosen later: only the first of these functions is used. */
  blobOf: (id: string) => Blob;
  onTakeOut: (id: string) => void;
  onClose: () => void;
}) {
  // As those of a chat, the newest first: so the first one is the furthest to the left.
  const messages = useMemo(
    () => items.filter(opens).map(messageOf).reverse(),
    [items],
  );
  const [files] = useState(
    () =>
      new Files(
        {
          bring: (_account, _ticket, request) => {
            const { messageId, show } = request as MediaRequest;
            return look(blobOf(messageId), show);
          },
          cancel: nothing,
          toUrl: (blob) => URL.createObjectURL(blob),
          dropUrl: (url) => URL.revokeObjectURL(url),
        },
        '',
        true,
        // The tray has them: here nothing stays that is not on screen.
        0,
      ),
  );
  // It hides that the microphone is open.
  useEffect(() => recordings.pause(), []);
  const scene = {
    account: '',
    files,
    connected: true,
    shown: true,
    messages: () => messages,
    open: nothing,
    askKey: nothing,
    copy: nothing,
    go: nothing,
    title: () => null,
    chat: null,
    apart: false,
    takeOut: ({ key }: Message) => onTakeOut(key),
  };
  return createPortal(
    <SceneContext value={scene}>
      <Viewer first={first} onClose={onClose} />
    </SceneContext>,
    // Beside the one of what was sent, and with its looks.
    document.querySelector('.conversation')!,
  );
}
