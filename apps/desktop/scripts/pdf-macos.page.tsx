/** The page of pdf-macos.ts: the pages of a PDF as the app draws them, and nothing else of the app. */
import { createRoot } from 'react-dom/client';
import { Pages } from '../src/viewer/pdf/Pages.tsx';
import '../src/theme.css';
import '../src/app.css';
import '../src/viewer/viewer.css';

declare global {
  interface Window {
    show: (base64: string) => Promise<string | null>;
  }
}

/** Opens it. The answer is why it does not, or null when it draws. */
window.show = (base64) =>
  new Promise((done) => {
    const bytes = Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
    createRoot(document.getElementById('root')!).render(
      <div className="conversation">
        <dialog
          className="viewer reading pdf"
          ref={(dialog) => {
            if (dialog && !dialog.open) dialog.showModal();
          }}
        >
          <Pages blob={new Blob([bytes])} onTrouble={done} />
        </dialog>
      </div>,
    );
    const look = () =>
      document.querySelector('.pages canvas') &&
      document.querySelector('.words > span')
        ? done(null)
        : setTimeout(look, 50);
    look();
  });
