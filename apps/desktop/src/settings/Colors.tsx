import { initialsOf } from '../account.tsx';
import { nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import type { Color } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { tinted } from '../tint.tsx';
import { Option } from './controls.tsx';
import type { Use } from './controls.tsx';
import { colorOf } from './preferences.ts';

const colors: readonly [Color, string][] = [
  ['green', 'Verde'],
  ['turquoise', 'Turquesa'],
  ['violet', 'Violeta'],
  ['pink', 'Rosa'],
  ['orange', 'Laranja'],
  ['sand', 'Areia'],
];

function Colors({
  full,
  value,
  ofApp,
  onChoose,
}: {
  full: string;
  /** Null follows the color of the app. */
  value: Color | null;
  /** The color of the app, where it can be followed. */
  ofApp?: Color;
  onChoose: (color: Color | null) => void;
}) {
  const choice = (color: Color | null, name: string, drawn: Color) => (
    <input
      key={name}
      type="radio"
      name={full}
      aria-label={name}
      title={name}
      style={{ color: `var(--choice-${drawn})` }}
      checked={value === color}
      onChange={() => onChoose(color)}
    />
  );
  return (
    <span className="colors" role="radiogroup" aria-label={full}>
      {ofApp && (
        <span {...tinted(ofApp, 'follows')}>
          {choice(null, 'Igual a Todas', ofApp)}
          <Icon name="all" />
        </span>
      )}
      {colors.map(([color, name]) => choice(color, name, color))}
    </span>
  );
}

/** The colors for one account, without its name: what is around them says it. */
function AccountColor({
  account,
  called,
  values,
  set,
}: Use & { account: string; called: string }) {
  return (
    <Colors
      full={`Cor de ${called}`}
      value={values.colors[account] ?? null}
      ofApp={values.color}
      onChoose={(color) => {
        const { [account]: _, ...others } = values.colors;
        void set({ colors: color ? { ...others, [account]: color } : others });
      }}
    />
  );
}

/** The color of the app, and of each account when there are others to tell it from. */
export function ColorChoice({
  views,
  ...use
}: Use & { views: readonly AccountView[] }) {
  const { values, set } = use;
  const several = views.length > 1;
  const full = several ? 'Cor de todas as contas' : 'Cor do app';
  const ofApp = (
    <Colors
      full={full}
      value={values.color}
      onChoose={(color) => color && void set({ color })}
    />
  );
  if (!several)
    return (
      <Option icon="look" label="Cor" full={full}>
        {ofApp}
      </Option>
    );
  return (
    <>
      <div className="option">
        <span {...tinted(values.color, 'tile account-all')} aria-hidden="true">
          <Icon name="all" />
        </span>
        <span className="named">Todas</span>
        {ofApp}
      </div>
      {views.map((view) => {
        const called = nameIn(views, view);
        return (
          <div key={view.account} className="option">
            <span
              {...tinted(colorOf(values, views, view), 'tile')}
              aria-hidden="true"
            >
              {initialsOf(view)}
            </span>
            <bdi className="named">{called}</bdi>
            <AccountColor {...use} account={view.account} called={called} />
          </div>
        );
      })}
    </>
  );
}
