/** Pictures of what is open, for the moment after it closed: nothing in them is read or clicked. */

/** The element without what is in it. */
const bare = (element: HTMLElement) => element.cloneNode() as HTMLElement;

export const photoIn = (viewer: HTMLElement): HTMLImageElement | null =>
  viewer.querySelector('figure > img');

/** The frame that a video shows, no larger than it is on screen. */
function frameOf(video: HTMLVideoElement): HTMLCanvasElement | null {
  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  if (video.readyState < 2 || !videoWidth) return null;
  const canvas = document.createElement('canvas');
  const scale = Math.min(
    1,
    (clientWidth * devicePixelRatio) / videoWidth,
    (clientHeight * devicePixelRatio) / videoHeight,
  );
  canvas.width = videoWidth * scale;
  canvas.height = videoHeight * scale;
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * The pages of a PDF that show, each in its place. Their canvases go with it, because the document
 * that had them closes: none is drawn or copied.
 */
function pagesOf(area: HTMLElement): HTMLElement {
  const all = area.getBoundingClientRect();
  const picture = document.createElement('div');
  for (const sheet of area.querySelectorAll<HTMLElement>('.paper-sheet')) {
    const { left, top, width, height } = sheet.getBoundingClientRect();
    const page = bare(sheet);
    Object.assign(page.style, {
      position: 'absolute',
      left: `${left - all.left}px`,
      top: `${top - all.top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    page.append(...sheet.childNodes);
    picture.append(page);
  }
  return picture;
}

/** What of a text or a table shows, and no more: a long one takes a quarter of a second to lay out. */
function sheetOf(area: HTMLElement): HTMLElement {
  const picture = bare(area);
  const all = area.getBoundingClientRect();
  const table = area.querySelector('table');
  if (table) {
    const copy = bare(table);
    const head = table.tHead!.cloneNode(true) as HTMLElement;
    // As wide as all of the rows made them.
    head.querySelectorAll('th').forEach((cell, at) => {
      const width = `${table.tHead!.rows[0]!.cells[at]!.offsetWidth}px`;
      Object.assign(cell.style, { boxSizing: 'border-box', width });
    });
    const rows = [...table.tBodies[0]!.rows].filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return bottom > all.top && top < all.bottom;
    });
    const body = document.createElement('tbody');
    body.append(...rows.map((row) => row.cloneNode(true)));
    const start = rows[0]?.getBoundingClientRect().top ?? 0;
    // The head stays at the top, and covers a part of the first one.
    if (rows[0])
      copy.style.marginTop = `${start - all.top - table.tHead!.offsetHeight}px`;
    Object.assign(copy.style, {
      width: `${table.offsetWidth}px`,
      tableLayout: 'fixed',
    });
    copy.append(head, body);
    picture.append(copy);
    return picture;
  }
  const text = area.querySelector('pre')!;
  const { left, top, right, width } = text.getBoundingClientRect();
  const letters = text.firstChild as Text;
  const caretAt = (x: number, y: number) => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the newer one is not in macOS 15
    const caret = document.caretRangeFromPoint(x, y);
    return caret?.startContainer === letters ? caret : null;
  };
  // From the start of the first line to the end of the last one.
  const start = top < all.top ? caretAt(left + 1, all.top + 1) : null;
  const end = caretAt(right - 1, all.bottom - 1);
  const copy = bare(text);
  copy.textContent = letters.data.slice(start?.startOffset, end?.startOffset);
  const { paddingTop } = getComputedStyle(text);
  const line = start?.getBoundingClientRect().top;
  Object.assign(copy.style, {
    position: 'absolute',
    left: `${left - all.left}px`,
    top: `${(line === undefined ? top : line - parseFloat(paddingTop)) - all.top}px`,
    width: `${width}px`,
  });
  picture.append(copy);
  return picture;
}

/** What is open, once there is something of it to see, and how to make a picture of it. */
export function largeIn(
  viewer: HTMLElement,
): { large: HTMLElement; copy: () => HTMLElement } | null {
  const photo = photoIn(viewer);
  if (photo)
    return photo.complete ? { large: photo, copy: () => bare(photo) } : null;
  const video = viewer.querySelector('video');
  const frame = video && frameOf(video);
  if (frame) return { large: video.parentElement!, copy: () => frame };
  // Until then only their blank paper is seen.
  const pages = viewer.querySelector<HTMLElement>(
    '.gone ~ .pages:has(.paper-sheet)',
  );
  if (pages) return { large: pages, copy: () => pagesOf(pages) };
  const sheet = viewer.querySelector<HTMLElement>('.desk, .cells');
  if (sheet) return { large: sheet, copy: () => sheetOf(sheet) };
  const blank = viewer.querySelector<HTMLElement>('.blank');
  return (
    blank && {
      large: blank,
      copy: () => {
        const copy = bare(blank);
        // Its color is only of what is in a viewer.
        copy.style.backgroundColor = getComputedStyle(blank).backgroundColor;
        return copy;
      },
    }
  );
}
