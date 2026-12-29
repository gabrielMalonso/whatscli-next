/**
 * Whether what a chat says needs a second line. It is measured without drawing it, because the
 * place of each row depends on the height of all the rows above, which are not on screen.
 */
import type { Saying } from './previews.ts';
import { unreadText } from '../unread.ts';
import type { Item } from './model.ts';

type Chat = Extract<Item, { type: 'chat' }>;
/** How wide words are, in px, in letters of the list. */
export type Measure = (text: string, bold: boolean) => number;
/** What stands beside the words, in px. */
export type Sizes = { icon: number; space: number; count: number };

export class Widths {
  private readonly measure: Measure;
  private readonly sizes: Sizes;
  private readonly widths = new WeakMap<Saying, number>();

  constructor(measure: Measure, sizes: Sizes) {
    this.measure = measure;
    this.sizes = sizes;
  }

  private widthOf(says: Saying): number {
    let width = this.widths.get(says);
    if (width === undefined) {
      const { icon, space } = this.sizes;
      width = says.icons * (icon + space / 2);
      for (const { text, style } of says.text)
        width += this.measure(text, style === 'bold');
      this.widths.set(says, width);
    }
    return width;
  }

  /**
   * Of the marks known from the start. For the ones that come later, such as the photos of a
   * chat, the words get shorter and the row keeps its height.
   */
  private marksOf({ chat, waiting, snoozed, back }: Chat): number {
    const { icon, space, count } = this.sizes;
    const marks: number[] = [];
    // As much as it can take: it grows by itself, and the row must not.
    if (waiting) marks.push(icon + space / 2 + this.measure('59 min', false));
    if (snoozed !== undefined) marks.push(icon);
    if (back !== undefined) marks.push(icon);
    // Which messages are of an agent is known only later, so each own one has room for it.
    if (chat.last.fromMe) marks.push(icon);
    if (chat.pinnedAt !== null) marks.push(icon);
    if (chat.unread === true)
      marks.push(
        chat.unreadMessages
          ? Math.max(
              count,
              space + this.measure(unreadText(chat.unreadMessages), true),
            )
          : count,
      );
    return marks.reduce((sum, width) => sum + width + space * 1.25, 0);
  }

  /** `room` is the width of the words and marks together. */
  two(item: Chat, room: number): boolean {
    return (
      !!item.says &&
      // The letters of the page can be a little wider than the measured ones.
      Math.ceil(this.widthOf(item.says)) + 1 + this.marksOf(item) > room
    );
  }
}
