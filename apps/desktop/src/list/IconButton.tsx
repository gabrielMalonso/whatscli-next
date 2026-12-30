import type { ComponentProps } from 'react';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';

/** A button with only an icon, and its whole name for a screen reader and under the mouse. */
export const IconButton = ({
  name,
  icon,
  className = 'only-icon',
  ...rest
}: ComponentProps<'button'> & { name: string; icon: IconName }) => (
  <button
    type="button"
    className={className}
    aria-label={name}
    title={name}
    {...rest}
  >
    <Icon name={icon} />
  </button>
);
