import {
  PasswordException,
  PDFWorker,
  RenderingCancelledException,
  TextLayer,
  getDocument,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
} from 'pdfjs-dist';
import { sharpness } from './layout.ts';
import type { Place, Size } from './layout.ts';
import { PageWords, Texts } from './words.ts';
import type { Piece } from './words.ts';

/** A point of a PDF is 1/72 of an inch, and a px of the page 1/96. */
const pxOfPoint = 96 / 72;
/** One that would take more than a gigabyte is left out, and said to be. */
const largestImage = 2 ** 28;

/** Of the words of one page, in pieces: a full one of small letters has some thousands. */
const mostPieces = 30_000;

/** How long a worker that is busy may take to let go of the document, in ms. */
const lastMs = 2000;

/** Why a PDF does not open: it asks for a password, or it is not a good one. */
export type Trouble = 'locked' | 'broken';

/** The words over a page, which nobody sees: each piece where it is drawn. */
export type Lettering = {
  element: HTMLElement;
  /** In points, before it is turned. */
  paper: Size;
  /** Of each piece, also of one without words, which is in no document. */
  spans: readonly HTMLElement[];
  words: PageWords;
  /** Of the paper itself, in quarters. */
  turns: number;
};

/**
 * One open PDF, which anybody can have sent. PDF.js reads it in a worker and draws it in a canvas.
 * Of the rest only its words come to the page, as text: no script, form, link or attached file. The worker has
 * no network, by the policy that `src-tauri/src/main.rs` gives it.
 */
export class Book {
  private readonly file: PDFDocumentProxy;
  readonly count: number;
  private readonly texts = new Texts(async (page) => {
    const { pieces } = await piecesOf(await this.file.getPage(page + 1));
    return new PageWords(pieces);
  });

  private constructor(file: PDFDocumentProxy) {
    this.file = file;
    this.count = file.numPages;
  }

  /** `onLost` hears that a part of it cannot be drawn here. `close` ends all, also the opening. */
  static open(
    blob: Blob,
    onLost: () => void,
  ): { opened: Promise<Book>; close: () => void } {
    const thread = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
    });
    const worker = PDFWorker.create({ port: thread });
    let task: PDFDocumentLoadingTask | null = null;
    let closed = false;
    // Its fonts are in the page, and PDF.js takes them away once the worker answers.
    const close = () => {
      closed = true;
      const end = () => {
        worker.destroy();
        thread.terminate();
      };
      const late = new Promise((done) => setTimeout(done, lastMs));
      Promise.race([task?.destroy(), late]).then(end, end);
    };
    const failed = new Promise<never>((_, reject) => {
      thread.addEventListener('error', () =>
        reject(new Error('The worker does not run')),
      );
    });
    thread.addEventListener('message', ({ data }) => {
      if (data === 'lost') onLost();
    });
    /** In place of the one of PDF.js, which has only addresses to fetch. */
    class Kept {
      async fetch({ filename }: { filename: string }) {
        const { fileOf } = await import('./kept.ts');
        return fileOf(filename);
      }
    }
    const reading = blob.arrayBuffer().then((data) => {
      if (closed) throw new Error('It was closed before it opened');
      task = getDocument({
        data,
        worker,
        BinaryDataFactory: Kept,
        useWorkerFetch: false,
        enableXfa: false,
        maxImageSize: largestImage,
      });
      return task.promise;
    });
    return {
      opened: Promise.race([reading, failed]).then((file) => new Book(file)),
      close,
    };
  }

  static troubleOf = (error: unknown): Trouble =>
    error instanceof PasswordException ? 'locked' : 'broken';

  /** Its size on paper, in px. */
  async sizeOf(page: number): Promise<Size> {
    const { width, height } = (await this.file.getPage(page + 1)).getViewport({
      scale: pxOfPoint,
    });
    return { width, height };
  }

  /** To search in them, or to copy them. */
  readonly wordsOf = (page: number): Promise<PageWords> => this.texts.of(page);

  /** Where a character of a page is, with the page turned by so many quarters. */
  async placeOf(
    page: number,
    character: number,
    turns: number,
  ): Promise<Place> {
    const words = await this.wordsOf(page);
    const proxy = await this.file.getPage(page + 1);
    const viewport = proxy.getViewport({
      scale: 1,
      rotation: (proxy.rotate + turns * 90) % 360,
    });
    const [x, y] = viewport.convertToViewportPoint(
      ...words.pointOf(character),
    ) as [number, number];
    return { page, across: x / viewport.width, down: y / viewport.height };
  }

  /** What lets the words of a page be selected. */
  async letter(page: number): Promise<Lettering> {
    const proxy = await this.file.getPage(page + 1);
    const { pieces, content } = await piecesOf(proxy);
    const viewport = proxy.getViewport({ scale: 1 });
    const element = document.createElement('div');
    const layer = new TextLayer({
      textContentSource: content,
      container: element,
      viewport,
    });
    await layer.render();
    const { pageWidth, pageHeight } = viewport.rawDims as Record<
      'pageWidth' | 'pageHeight',
      number
    >;
    element.className = 'words';
    // For a style sheet of PDF.js, which is not here.
    element.style.width = element.style.height = '';
    const spans = layer.textDivs;
    // PDF.js leaves the size of the letters to its own style sheet.
    for (const { style } of spans)
      style.fontSize = style.getPropertyValue('--font-height');
    return {
      element,
      paper: { width: pageWidth, height: pageHeight },
      spans,
      words: new PageWords(pieces),
      turns: proxy.rotate / 90,
    };
  }

  /**
   * A page `width` px wide, turned by so many quarters. Null when it is no longer wanted: what is
   * being drawn stops at once.
   */
  async draw(
    page: number,
    width: number,
    turns: number,
    signal: AbortSignal,
  ): Promise<HTMLCanvasElement | null> {
    const proxy = await this.file.getPage(page + 1);
    if (signal.aborted) return null;
    const rotation = (proxy.rotate + turns * 90) % 360;
    const plain = proxy.getViewport({ scale: 1, rotation });
    const shown = {
      width,
      height: (width * plain.height) / plain.width,
    };
    const viewport = proxy.getViewport({
      scale:
        (width / plain.width) * sharpness(shown, window.devicePixelRatio || 1),
      rotation,
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const drawing = proxy.render({ canvas, viewport });
    const stop = () => drawing.cancel();
    signal.addEventListener('abort', stop);
    try {
      await drawing.promise;
      return canvas;
    } catch (error) {
      release(canvas);
      if (error instanceof RenderingCancelledException) return null;
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
      // Its images, which another drawing brings again.
      proxy.cleanup();
    }
  }
}

type Content = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

/** The words of a page as the worker reads them, and no more than a page can need. */
async function piecesOf(
  page: PDFPageProxy,
): Promise<{ pieces: Piece[]; content: Content }> {
  const content: Content = { items: [], styles: {}, lang: null };
  const reader = (
    page.streamTextContent() as ReadableStream<Content>
  ).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    content.lang ??= value.lang;
    Object.assign(content.styles, value.styles);
    content.items.push(...value.items);
    if (content.items.length <= mostPieces) continue;
    content.items.length = mostPieces;
    reader.cancel(new Error('Enough')).catch(() => {});
    break;
  }
  // The other kind of item, a mark, is only for who asks for it.
  return { pieces: content.items as Piece[], content };
}

/** WebKit would keep its pixels until it next looks for what nobody uses. */
export function release(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0;
}
