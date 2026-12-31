/** The page of pdf-macos.ts: the pages of a PDF as the app draws them, and nothing else of the app. */
import { createRoot } from 'react-dom/client';
import { SceneContext } from '../src/media/scene.tsx';
import type { Scene } from '../src/media/scene.tsx';
import { Pages } from '../src/viewer/pdf/Pages.tsx';
import '../src/theme.css';
import '../src/app.css';
import '../src/viewer/viewer.css';

declare global {
  interface Window {
    show: (base64: string) => Promise<string>;
  }
}

/** Opens it. The answer comes only when it does not, and says why. */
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
          {/* Of the conversation the pages only ask whether the file still waits to be sent. */}
          <SceneContext value={{} as Scene}>
            <Pages
              blob={new Blob([bytes])}
              isWide
              beside={null}
              onTrouble={done}
            />
          </SceneContext>
        </dialog>
      </div>,
    );
  });
