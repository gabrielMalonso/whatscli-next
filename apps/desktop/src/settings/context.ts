import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Preferences } from './preferences.ts';

/** Where they are kept, on this computer. */
export const PreferencesContext = createContext<Preferences | null>(null);

/** What the person chose, for a piece far from the settings. It draws again when it changes. */
export function usePreferences() {
  const preferences = useContext(PreferencesContext)!;
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  return { preferences, values };
}
