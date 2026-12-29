import { useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { BackgroundChoice, ColorChoice } from './Colors.tsx';
import { Cards, Either, Option, Switch } from './controls.tsx';
import type { Use } from './controls.tsx';
import { Zooming } from './Zooming.tsx';

/** The app in a theme, whatever the one around it is: the list, and two messages. */
const Mini = ({ theme }: { theme: 'dark' | 'light' }) => (
  <span className="mini" style={{ colorScheme: theme }}>
    <span>
      <u />
      <u />
      <u />
    </span>
    <span>
      <i />
      <i />
    </span>
  </span>
);

/** Some rows of the list, each with as many lines of what it says. */
const Rows = ({ count, lines }: { count: number; lines: number }) => (
  <span className="rows-of">
    {Array.from({ length: count }, (_, row) => (
      <span key={row}>
        <i />
        <span>
          {Array.from({ length: lines }, (_, line) => (
            <u key={line} />
          ))}
        </span>
      </span>
    ))}
  </span>
);

/** The pace, and a square that goes and comes back in the one that was just chosen. */
function Pace(use: Use) {
  const [times, setTimes] = useState(0);
  return (
    <Option icon="motion" label="Animações">
      <span className="hops" aria-hidden="true">
        <i key={times} className={times ? 'hop' : undefined} />
      </span>
      <span onChange={() => setTimes(times + 1)}>
        <Either
          {...use}
          name="pace"
          full="Animações"
          options={[
            ['calm', 'Discretas'],
            ['natural', 'Naturais'],
            ['loose', 'Soltas'],
          ]}
        />
      </span>
    </Option>
  );
}

/** How the app looks. */
export function Look({
  views,
  ...use
}: Use & { views: readonly AccountView[] }) {
  return (
    <>
      <h3>Tema</h3>
      <Cards
        {...use}
        name="theme"
        full="Tema"
        options={[
          ['light', 'Claro', <Mini key="mini" theme="light" />, 'sun'],
          ['dark', 'Escuro', <Mini key="mini" theme="dark" />, 'moon'],
          [
            'auto',
            'Automático',
            <span key="mini" className="minis">
              <Mini theme="light" />
              <Mini theme="dark" />
            </span>,
            'computer',
          ],
        ]}
      />
      <h3>Cor</h3>
      <ColorChoice {...use} several={views.length > 1} />
      <h3>Fundo</h3>
      <BackgroundChoice {...use} />
      <h3>Lista de conversas</h3>
      <Cards
        {...use}
        name="compact"
        full="Lista de conversas"
        options={[
          [false, 'Confortável', <Rows key="rows" count={2} lines={2} />],
          [true, 'Compacta', <Rows key="rows" count={4} lines={1} />],
        ]}
      />
      <h3>Detalhes</h3>
      <Switch
        {...use}
        name="pattern"
        icon="image"
        label="Desenho atrás das mensagens"
      />
      <Pace {...use} />
      <Zooming {...use} />
    </>
  );
}
