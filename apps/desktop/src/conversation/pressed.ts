import type { KeyboardEvent, MouseEvent } from 'react';

/** For what is pressed as a button and is not one of HTML, whose words nobody can select. */
export const pressed = (onPress: (event: MouseEvent<HTMLElement>) => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: (event: MouseEvent<HTMLElement>) => {
    // The end of a selection is no click. A key has no detail.
    if (!event.detail || getSelection()?.isCollapsed !== false) onPress(event);
  },
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) event.currentTarget.click();
  },
});
