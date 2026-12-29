/**
 * Writes an emoji where the caret of a text box is, or in place of a part of the text, and gives
 * the box the keyboard. As if it were typed: the box hears of it, and Ctrl+Z takes it out.
 */
export function write(
  box: HTMLTextAreaElement,
  emoji: string,
  [from, to] = [box.selectionStart, box.selectionEnd],
): void {
  box.focus({ preventScroll: true });
  box.setSelectionRange(from, to);
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Nothing else writes in a text box and leaves the undo of the system whole.
  document.execCommand('insertText', false, emoji);
}
