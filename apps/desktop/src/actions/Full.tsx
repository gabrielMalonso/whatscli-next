import { useEffect, useRef } from 'react';

/** Why a chat was not pinned, as WhatsApp says it. Nothing was unpinned to make room. */
export function Full({
  said,
  onClose,
}: {
  /** Names the account when there are others. */
  said: (text: string) => string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="full"
      aria-labelledby="full"
      onClose={onClose}
    >
      <p id="full">{said('Você pode fixar até 3 conversas.')}</p>
      <button type="button" onClick={() => dialog.current?.close()}>
        OK
      </button>
    </dialog>
  );
}
