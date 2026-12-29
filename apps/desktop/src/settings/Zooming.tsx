import { command } from '../conversation/typing.ts';
import { Icon } from '../list/icons.tsx';
import { zoomBy } from '../zoom.ts';
import { Option } from './controls.tsx';
import type { Use } from './controls.tsx';

const steps = [
  [-1, 'minus', 'Diminuir', '−'],
  [1, 'plus', 'Aumentar', '+'],
] as const;

/** How large everything in the window is, one step at a time. */
export function Zooming({ values: { zoom }, set }: Use) {
  const [smaller, larger] = steps.map(([step, icon, name, key]) => {
    const wanted = zoomBy(zoom, step);
    return (
      <button
        key={name}
        type="button"
        className="only-icon"
        aria-label={name}
        title={`${name} (${command}${key})`}
        // Not `disabled`, which would take the keyboard from it.
        aria-disabled={wanted === zoom}
        onClick={() => {
          if (wanted !== zoom) void set({ zoom: wanted });
        }}
      >
        <Icon name={icon} />
      </button>
    );
  });
  return (
    <Option icon="zoom" label="Tamanho" full="Tamanho de tudo na janela">
      <span className="zoom" role="group" aria-label="Tamanho">
        {smaller}
        <output>{zoom}%</output>
        {larger}
      </span>
    </Option>
  );
}
