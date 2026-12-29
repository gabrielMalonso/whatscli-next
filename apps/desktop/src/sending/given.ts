import { useEffect, useEffectEvent, useState } from 'react';
import type { DragEvent } from 'react';
import type { OnFiles } from './Add.tsx';

type Transfer = Pick<DataTransfer, 'types' | 'files'> & {
  items: Iterable<Pick<DataTransferItem, 'webkitGetAsEntry'>>;
};

const hasFiles = (data: Pick<Transfer, 'types'> | null): boolean =>
  !!data?.types.includes('Files');

/** The files dropped, without the folders, which come as files that cannot be read. */
export function filesOf({ files, items }: Transfer): {
  files: File[];
  folders: number;
} {
  // In the order of the files, one entry for each.
  const entries = [...items]
    .map((item) => item.webkitGetAsEntry())
    .filter((entry) => entry !== null);
  const given = [...files];
  const kept = given.filter((_, index) => !entries[index]?.isDirectory);
  return { files: kept, folders: given.length - kept.length };
}

/**
 * What is pasted, when it is files. An app can give the same thing as words and as a picture of
 * them; then the words are what a text box gets.
 */
export const pastedFiles = (data: Pick<Transfer, 'types' | 'files'> | null) =>
  hasFiles(data) && !data!.types.includes('text/plain') ? [...data!.files] : [];

/** A file dropped where nothing takes it does nothing, instead of opening in the window. */
export function refuseStrayFiles(): void {
  for (const name of ['dragover', 'drop'] as const)
    window.addEventListener(name, (event) => {
      if (event.defaultPrevented || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'none';
    });
}

/**
 * Files dropped on a chat, or pasted while it is on screen. They only go to its tray: nothing
 * is sent. `onFiles` is null when the chat takes none.
 */
export function useGiven(onFiles: OnFiles | null, shown: boolean) {
  /** What the files are over now, inside the chat. */
  const [over, setOver] = useState<EventTarget | null>(null);
  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const { target } = event;
    if (
      !onFiles ||
      !shown ||
      (target instanceof Element && target.closest('input, dialog')) ||
      document.querySelector('dialog[open]')
    )
      return;
    const files = pastedFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    onFiles(files, 'media');
  });
  useEffect(() => {
    const listener = (event: ClipboardEvent) => onPaste(event);
    window.addEventListener('paste', listener);
    return () => window.removeEventListener('paste', listener);
  }, []);
  const take = (event: DragEvent): boolean => {
    if (!onFiles || !hasFiles(event.dataTransfer)) return false;
    event.preventDefault();
    return true;
  };
  return {
    dropping: over !== null && onFiles !== null,
    onDragEnter: (event: DragEvent) => {
      if (take(event)) setOver(event.target);
    },
    onDragOver: (event: DragEvent) => {
      if (take(event)) event.dataTransfer.dropEffect = 'copy';
    },
    // The next element is entered before this one is left.
    onDragLeave: (event: DragEvent) =>
      setOver((now) => (now === event.target ? null : now)),
    onDrop: (event: DragEvent) => {
      setOver(null);
      if (!take(event)) return;
      const { files, folders } = filesOf(event.dataTransfer);
      onFiles!(files, 'media', folders);
    },
  };
}
