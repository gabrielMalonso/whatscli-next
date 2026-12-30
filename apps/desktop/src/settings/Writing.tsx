import { useId } from 'react';
import { Drawing } from '../emoji/Drawing.tsx';
import { Own } from '../emoji/Own.tsx';
import { Icon } from '../list/icons.tsx';
import { Cards, Switch } from './controls.tsx';
import type { Use } from './controls.tsx';
import { Downloading } from './Downloading.tsx';
import './writing.css';

/** The key, and what it does: the message goes, or there is another line. */
const Enter = ({ sends }: { sends: boolean }) => (
  <span className="does">
    <kbd>
      <Icon name="enter" />
    </kbd>
    →
    {sends ? (
      <span className="goes">
        <Icon name="send" />
      </span>
    ) : (
      <span className="lines">
        <u />
        <u />
      </span>
    )}
  </span>
);

/** An invented photo, that loses its edges when it goes smaller. */
function Balloons({ soft = false }: { soft?: boolean }) {
  const sky = useId();
  return (
    <svg
      className={soft ? 'photo soft' : 'photo'}
      viewBox="0 0 200 60"
      preserveAspectRatio="xMidYMid slice"
    >
      <linearGradient id={sky} x2="0" y2="1">
        <stop className="above" />
        <stop className="below" offset="1" />
      </linearGradient>
      <path fill={`url(#${sky})`} d="M0 0h200v60H0z" />
      <path className="strings" d="M52 30l-3 26M86 24l-4 30M118 36l-3 20" />
      <circle className="red" cx="52" cy="20" r="13" />
      <circle className="blue" cx="86" cy="15" r="10" />
      <circle className="yellow" cx="118" cy="29" r="8" />
      <path className="hills" d="M0 60V52Q50 40 110 50T200 44V60z" />
    </svg>
  );
}

/** How messages are written, answered with an emoji and sent. */
export function Writing(use: Use) {
  return (
    <>
      <h3>Tecla Enter</h3>
      <Cards
        {...use}
        name="enterSends"
        full="Tecla Enter"
        options={[
          [true, 'Envia', <Enter key="enter" sends />],
          [false, 'Pula linha', <Enter key="enter" sends={false} />],
        ]}
      />
      <h3>Enquanto escreve</h3>
      <Switch {...use} name="spelling" icon="spell" label="Corretor">
        <span className="example" aria-hidden="true">
          <u>camihno</u>
        </span>
      </Switch>
      <Switch {...use} name="smileys" icon="smile" label="Carinhas viram emoji">
        <span className="example" aria-hidden="true">
          :) → <Drawing text="🙂" />
        </span>
      </Switch>
      <h3>Suas reações</h3>
      <div className="own-reactions">
        <Own label="Suas reações" />
      </div>
      <h3>Qualidade das fotos</h3>
      <Cards
        {...use}
        name="photoQuality"
        full="Qualidade das fotos"
        options={[
          [
            'standard',
            'Normal, vai mais rápido',
            <Balloons key="photo" soft />,
          ],
          ['high', 'Alta', <Balloons key="photo" />],
        ]}
      />
      <Downloading {...use} />
    </>
  );
}
