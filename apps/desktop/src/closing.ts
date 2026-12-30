/**
 * What the app says when it was asked to end and stays, until it is asked again. Always one line,
 * also over the narrowest list, where some 30 letters fit.
 */
export function whyOpen({
  mac,
  loses,
  audio,
  text,
}: {
  /** There the window only hides, and the app ends with ⌘Q. */
  mac: boolean;
  /** Something on its way would be lost. */
  loses: boolean;
  audio: boolean;
  /** A text waits for a connection. The person asked to hear no more for one than for nothing. */
  text: boolean;
}): string {
  if (!loses || (text && !audio))
    return `${mac ? 'Aperte ⌘Q' : 'Feche'} de novo para sair`;
  const what = audio ? 'Áudio por enviar' : 'Ação a caminho';
  return `${what}. ${mac ? '⌘Q' : 'Feche'} de novo`;
}

/** For as long as a second ⌘Q ends the app: `TWICE`, in `src-tauri/src/closing.rs`. */
export const againMs = 2000;
