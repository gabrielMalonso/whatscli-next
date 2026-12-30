import { useEffect, useState } from 'react';

type Viewer = typeof import('./Viewer.tsx');

let held: Viewer | null = null;

/**
 * What opens a photo or a file over the app, or null for the moment before the first chat has it.
 * It is in a file of its own, so that the app starts with less. Whoever calls this brings it, also
 * with nothing to open yet: a click then opens at once, which a video needs to play by itself.
 */
export function useViewer(): Viewer | null {
  const [viewer, setViewer] = useState(held);
  useEffect(() => {
    if (viewer) return;
    let here = true;
    void import('./Viewer.tsx').then((loaded) => {
      held = loaded;
      if (here) setViewer(loaded);
    });
    return () => {
      here = false;
    };
  }, [viewer]);
  return viewer;
}
