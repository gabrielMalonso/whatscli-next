import { createContext, useContext } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Color } from './bridge.ts';

/** `--main` for one element and what is in it. The class works out again what comes from it. */
export const tinted = (color: Color, className = '') => ({
  className: `${className} tint`.trimStart(),
  style: { '--main': `var(--choice-${color})` } as CSSProperties,
});

const TintContext = createContext<Color | null>(null);

/** Gives a part of the app the color of an account, also to the menus that open from it. */
export function Tint({
  color,
  children,
}: {
  color: Color | null;
  children: ReactNode;
}) {
  if (!color) return children;
  return (
    <TintContext value={color}>
      <div {...tinted(color, 'as-parent')}>{children}</div>
    </TintContext>
  );
}

/** For what is drawn out of its place, over the window. Null where the app has its own color. */
export const useTint = (): Color | null => useContext(TintContext);
