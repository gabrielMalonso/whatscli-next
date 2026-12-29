import type { Background, Color } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { tinted } from '../tint.tsx';
import { Option } from './controls.tsx';
import type { Use } from './controls.tsx';

const colors: readonly [Color, string][] = [
  ['green', 'Verde'],
  ['lime', 'Limão'],
  ['yellow', 'Amarelo'],
  ['orange', 'Laranja'],
  ['coral', 'Coral'],
  ['red', 'Vermelho'],
  ['pink', 'Rosa'],
  ['magenta', 'Magenta'],
  ['violet', 'Violeta'],
  ['blue', 'Azul'],
  ['sky', 'Céu'],
  ['cyan', 'Ciano'],
  ['turquoise', 'Turquesa'],
  ['white', 'Branco'],
];

const backgrounds: readonly [Background, string][] = [
  ['black', 'Preto'],
  ['coal', 'Carvão'],
  ['plum', 'Ameixa'],
  ['ocean', 'Oceano'],
  ['forest', 'Floresta'],
  ['ember', 'Brasa'],
  ['iris', 'Íris'],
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
export function AccountColor({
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

/** The color of the app. Each account has its own in "Contas". */
export function ColorChoice({
  several,
  values,
  set,
}: Use & { several: boolean }) {
  const full = several ? 'Cor de todas as contas' : 'Cor do app';
  return (
    <Option icon="look" label="Cor" full={full}>
      <Colors
        full={full}
        value={values.color}
        onChoose={(color) => color && void set({ color })}
      />
    </Option>
  );
}

/** What is behind everything, in the whole app: no account has one of its own. */
export function BackgroundChoice({ values, set }: Use) {
  const full = 'Fundo do app';
  return (
    <Option icon="bucket" label="Fundo" full={full}>
      <span className="colors" role="radiogroup" aria-label={full}>
        {backgrounds.map(([background, name]) => (
          <input
            key={background}
            type="radio"
            name={full}
            aria-label={name}
            title={name}
            data-background={background}
            checked={values.background === background}
            onChange={() => void set({ background })}
          />
        ))}
      </span>
    </Option>
  );
}
