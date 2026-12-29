import { leave } from '../motion.ts';

/** The page that goes, while React may put another in its place. */
let going: HTMLElement | null = null;

/** Where `button` is from the search box of a panel: for its style, before it has its own size. */
function boxAt(button: DOMRect, panel: HTMLElement): void {
  const search = panel.querySelector<HTMLElement>(':scope > .search')!;
  const icon = search.querySelector('.icon')!;
  const box = search.getBoundingClientRect();
  const mark = icon.getBoundingClientRect();
  const x = button.left - box.left;
  const y = button.top - box.top;
  const across = button.left + button.width / 2 - mark.left - mark.width / 2;
  const down = button.top + button.height / 2 - mark.top - mark.height / 2;
  const { style } = search;
  style.setProperty(
    '--there',
    `translate(${x}px, ${y}px) scale(${button.width / box.width}, ${button.height / box.height})`,
  );
  style.setProperty('--there-mark', `translate(${across}px, ${down}px)`);
  panel.classList.add('from-button');
}

/** The search of a chat opened: its box grows from where the button was. */
export function growSearch(panel: HTMLElement, button: DOMRect): void {
  // Without the movement from the side, which would count in its measures.
  panel.classList.add('turned');
  boxAt(button, panel);
}

/** A page of the panel is in the document. Returns what to do as it goes. */
export function arrive(panel: HTMLElement): () => void {
  // Its place was already open, so only what is in it shows. The same page again is StrictMode.
  if (going !== panel) panel.classList.toggle('turned', going !== null);
  going = null;
  return () => {
    going = panel;
    leave(panel, 'panel', (picture) => {
      // Nobody took its place.
      const closed = going === panel;
      going = null;
      if (!closed) return false;
      const button = document.querySelector('.conversation .find');
      if (
        panel.classList.contains('from-button') &&
        button?.checkVisibility({ visibilityProperty: true })
      ) {
        picture.classList.add('from-button');
        // Its measures exist only once it is drawn.
        document.body.append(picture);
        boxAt(button.getBoundingClientRect(), picture);
      }
      return true;
    });
  };
}
