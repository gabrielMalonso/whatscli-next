import { useEffect, useRef } from 'react';

/** Why a chat was not pinned, as WhatsApp says it. Nothing was unpinned to make room. */
export function Full({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="full"
      aria-labelledby="full"
      onClose={onClose}
      // The list has uses of its own for Escape, and would keep it from closing this.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <p id="full">Você pode fixar até 3 conversas.</p>
      <button type="button" onClick={() => dialog.current?.close()}>
        OK
      </button>
    </dialog>
  );
}
