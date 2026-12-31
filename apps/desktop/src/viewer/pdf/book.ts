import {
  PasswordException,
  PDFWorker,
  RenderingCancelledException,
  getDocument,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import { sharpness } from './layout.ts';
import type { Size } from './layout.ts';

/** A point of a PDF is 1/72 of an inch, and a px of the page 1/96. */
const pxOfPoint = 96 / 72;
/** One that would take more than a gigabyte is left out, and said to be. */
const largestImage = 2 ** 28;

/** How long a worker that is busy may take to let go of the document, in ms. */
const lastMs = 2000;

/** Why a PDF does not open: it asks for a password, or it is not a good one. */
export type Trouble = 'locked' | 'broken';

/**
 * One open PDF, which anybody can have sent. PDF.js reads it in a worker and draws it in a canvas,
 * and nothing else of it comes to the page: no script, form, link or attached file. The worker has
 * no network, by the policy that `src-tauri/src/main.rs` gives it.
 */
export class Book {
  private readonly file: PDFDocumentProxy;
  readonly count: number;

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

/** WebKit would keep its pixels until it next looks for what nobody uses. */
export function release(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0;
}
