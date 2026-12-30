import type { ReactNode } from 'react';
import type { PreferenceValues } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import type { Preferences } from './preferences.ts';

/** What is chosen now, and how to choose. */
export type Use = {
  values: PreferenceValues;
  set: Preferences['set'];
};

/**
 * What an option is: a drawing, a word or two, and in full for a screen reader and the mouse, when
 * the words alone say less.
 */
type Named = { icon: IconName; label: string; full?: string };

/** An option and its control. It has no sentence that explains it. */
export function Option({
  icon,
  label,
  full = label,
  children,
}: Named & { children?: ReactNode }) {
  return (
    <div className="option" title={full}>
      <Icon name={icon} />
      <span className="named">{label}</span>
      {children}
    </div>
  );
}

/** Why a change was not kept. */
export const Trouble = ({ said }: { said: string | null }) =>
  said && (
    <p className="problem" role="alert">
      {said}
    </p>
  );

type Switches = {
  [Name in keyof PreferenceValues]: PreferenceValues[Name] extends boolean
    ? Name
    : never;
}[keyof PreferenceValues];

export function Switch({
  values,
  set,
  name,
  disabled,
  children,
  ...named
}: Use &
  Named & {
    name: Switches;
    disabled?: boolean;
    /** Before the switch. */
    children?: ReactNode;
  }) {
  return (
    <Option {...named}>
      {children}
      <input
        type="checkbox"
        role="switch"
        aria-label={named.full ?? named.label}
        checked={values[name]}
        disabled={disabled}
        onChange={(event) => void set({ [name]: event.target.checked })}
      />
    </Option>
  );
}

type Choices<Name extends keyof PreferenceValues> = Use & {
  name: Name;
  /** What is chosen, for a screen reader. */
  full: string;
};

/** One value or another, side by side. */
export function Either<Name extends keyof PreferenceValues>({
  values,
  set,
  name,
  full,
  options,
}: Choices<Name> & {
  options: readonly [PreferenceValues[Name], string][];
}) {
  return (
    <span className="either" role="radiogroup" aria-label={full}>
      {options.map(([value, called]) => (
        <label key={called}>
          <input
            type="radio"
            name={name}
            checked={values[name] === value}
            onChange={() => void set({ [name]: value })}
          />
          {called}
        </label>
      ))}
    </span>
  );
}

/** One value or another, each with a picture of what it does. */
export function Cards<Name extends keyof PreferenceValues>({
  values,
  set,
  name,
  full,
  options,
}: Choices<Name> & {
  /** The icon goes beside the name. */
  options: readonly [PreferenceValues[Name], string, ReactNode, IconName?][];
}) {
  return (
    <div className="cards" role="radiogroup" aria-label={full}>
      {options.map(([value, called, picture, icon]) => (
        <label key={called}>
          <input
            type="radio"
            name={name}
            checked={values[name] === value}
            onChange={() => void set({ [name]: value })}
          />
          <span className="card" aria-hidden="true">
            {picture}
          </span>
          <span className="called">
            {icon && <Icon name={icon} />}
            {called}
          </span>
        </label>
      ))}
    </div>
  );
}
