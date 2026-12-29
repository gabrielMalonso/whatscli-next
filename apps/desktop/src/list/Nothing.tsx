import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import './nothing.css';

/** In the middle of a list without rows, once it is known that there are none. */
export const Nothing = ({
  icon,
  text,
}: {
  icon: IconName;
  text: ReactNode;
}) => (
  <div className="nothing-here" role="presentation">
    <Icon name={icon} />
    {text}
  </div>
);
