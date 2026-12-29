import type { ComponentProps } from 'react';
import { Icon } from '../list/icons.tsx';
import './check.css';

/** A box to choose something, in the colors of the app: that of the system is white. */
export const Check = (props: ComponentProps<'input'>) => (
  <span className="check">
    <input type="checkbox" {...props} />
    <Icon name="sent" />
  </span>
);
