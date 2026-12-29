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

/** What an option is: a drawing, a word or two, and in full for a screen reader and the mouse. */
type Named = { icon: IconName; label: string; full: string };

/** An option and its control. It has no sentence that explains it. */
export function Option({
  icon,
  label,
  full,
  children,
}: Named & { children: ReactNode }) {
  return (
    <div className="option" title={full}>
      <Icon name={icon} />
      <span className="named">{label}</span>
      {children}
    </div>
  );
}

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
        aria-label={named.full}
        checked={values[name]}
        disabled={disabled}
        onChange={(event) => void set({ [name]: event.target.checked })}
      />
    </Option>
  );
}

/** One value or another, side by side. */
export function Either<Name extends keyof PreferenceValues>({
  values,
  set,
  name,
  options,
  ...named
}: Use &
  Named & {
    name: Name;
    options: readonly [PreferenceValues[Name], string][];
  }) {
  return (
    <Option {...named}>
      <span className="either" role="radiogroup" aria-label={named.full}>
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
    </Option>
  );
}
