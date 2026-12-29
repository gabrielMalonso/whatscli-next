import { createContext, useContext, useSyncExternalStore } from 'react';
import type { PreferenceValues } from '../bridge.ts';
import type { Preferences } from '../settings/preferences.ts';

/** Where they are kept, on this computer. */
export const PreferencesContext = createContext<Preferences | null>(null);

/** The text and the reactions have emoji of late of their own, as in WhatsApp. */
export type Kind = 'emojiUsed' | 'emojiReacted';
/** As many as `preferences.rs` takes. */
const most = 24;

/** What to keep once an emoji was used, and in which skin when it was just chosen. */
export function withUsed(
  values: PreferenceValues,
  kind: Kind,
  text: string,
  skin?: { of: string; tones: string },
): Partial<PreferenceValues> {
  const change: Partial<PreferenceValues> = {
    [kind]: [text, ...values[kind].filter((one) => one !== text)].slice(
      0,
      most,
    ),
  };
  if (!skin) return change;
  const { [skin.of]: _before, ...others } = values.emojiTones;
  change.emojiTones = skin.tones
    ? { ...others, [skin.of]: skin.tones }
    : others;
  return change;
}

export function useUsed(kind: Kind) {
  const preferences = useContext(PreferencesContext)!;
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  return {
    used: values[kind],
    tones: values.emojiTones,
    keep: (text: string, skin?: { of: string; tones: string }) =>
      void preferences.set(withUsed(preferences.snapshot(), kind, text, skin)),
  };
}
