import { createContext, useContext, useSyncExternalStore } from 'react';
import { sameEmoji } from '../actions/doing.ts';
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
  /** Not for one that was only put in the menu of a message. */
  late = true,
): Partial<PreferenceValues> {
  const change: Partial<PreferenceValues> = {};
  if (late)
    change[kind] = [text, ...values[kind].filter((one) => one !== text)].slice(
      0,
      most,
    );
  if (!skin) return change;
  const { [skin.of]: _before, ...others } = values.emojiTones;
  change.emojiTones = skin.tones
    ? { ...others, [skin.of]: skin.tones }
    : others;
  return change;
}

type Used = [
  text: string,
  skin?: { of: string; tones: string },
  late?: boolean,
];

export function useUsed(kind: Kind) {
  const preferences = useContext(PreferencesContext)!;
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  return {
    used: values[kind],
    tones: values.emojiTones,
    keep: (...used: Used) =>
      void preferences.set(withUsed(preferences.snapshot(), kind, ...used)),
  };
}

/** As many as `preferences.rs` takes: they and a button are as wide as the row above them. */
export const mostOwn = 6;
/** Digits, words and spaces are none. New ones, which the web view can not know yet, are. */
const looksRight =
  /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))[^a-z\s]+$/iu;
/** Those of the file that can be drawn: a strange one there does not take the others with it. */
export const ownOf = ({ emojiOwn }: PreferenceValues): readonly string[] =>
  emojiOwn.filter((one) => looksRight.test(one));

/**
 * With `text` at a place, or after the last one. None is there twice: one that is already there
 * changes places with the one that it takes the place of.
 */
export function withOwn(
  own: readonly string[],
  index: number,
  text: string,
): readonly string[] {
  const before = own.findIndex((one) => sameEmoji(one, text));
  if (before >= 0 && index >= own.length) return own;
  const next = [...own];
  if (before >= 0) next[before] = own[index]!;
  next[index] = text;
  return next;
}

export function useOwn() {
  const preferences = useContext(PreferencesContext)!;
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  return {
    own: ownOf(values),
    keep: (emojiOwn: readonly string[]) => void preferences.set({ emojiOwn }),
  };
}
