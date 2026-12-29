import { useEffect, useState } from 'react';
import { Icon } from '../list/icons.tsx';
import { Ribbon } from '../media/Ribbon.tsx';
import type { Now } from '../media/wave.ts';
import { Either } from './controls.tsx';
import type { Use } from './controls.tsx';

/** An invented audio, without a sound: the microphone above would hear it. */
const levels = Array.from({ length: 72 }, (_, at) =>
  Math.abs(Math.sin(at * 0.37) * Math.sin(at * 0.11 + 1)),
);
/** At the usual speed, in ms. */
const lasts = 4200;

/** How fast voice messages begin to play, and how fast that is. */
export function Rate(use: Use) {
  const [playing, setPlaying] = useState<{ now: Now } | null>(null);
  const [part, setPart] = useState(0);
  const play = (rate: number) => {
    const from = performance.now();
    const now = () => Math.min(1, ((performance.now() - from) * rate) / lasts);
    setPart(0);
    setPlaying({ now });
  };
  useEffect(() => {
    if (!playing) return;
    // The drawing itself moves between two of these, unless there is to be less motion.
    const timer = setInterval(() => {
      const part = playing.now();
      setPart(part < 1 ? part : 0);
      if (part === 1) setPlaying(null);
    }, 250);
    return () => clearInterval(timer);
  }, [playing]);
  const name = playing ? 'Parar' : 'Ver a velocidade';
  return (
    <div className="rate">
      <button
        type="button"
        className="play"
        aria-label={name}
        title={name}
        onClick={() => {
          if (!playing) return play(Number(use.values.voiceRate));
          setPlaying(null);
          setPart(0);
        }}
      >
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <span className="heard">
        <Ribbon levels={levels} part={part} playing={playing?.now ?? null} />
      </span>
      <Either
        {...use}
        set={(change) => {
          play(Number(change.voiceRate));
          return use.set(change);
        }}
        name="voiceRate"
        full="Velocidade das mensagens de voz"
        options={[
          ['1', '1×'],
          ['1.5', '1,5×'],
          ['2', '2×'],
        ]}
      />
    </div>
  );
}
