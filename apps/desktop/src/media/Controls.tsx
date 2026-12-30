import type { MouseEvent } from 'react';
import { Icon } from '../list/icons.tsx';
import { duration } from './look.ts';
import type { Playing } from './player.ts';
import { player } from './scene.tsx';

/** Plays and pauses. While the file is on its way, a ring stands over it. */
export function Play({
  playing,
  loading,
  full = false,
  disabled = false,
  onClick,
}: {
  playing: boolean;
  loading: boolean;
  /** Full of color, as the one that sends. */
  full?: boolean;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLElement>) => void;
}) {
  const name = playing ? 'Pausar' : 'Tocar';
  return (
    <>
      <button
        type="button"
        className={full ? 'play' : 'play only-icon'}
        aria-label={name}
        title={name}
        disabled={disabled}
        onClick={onClick}
      >
        {!loading && <Icon name={playing ? 'pause' : 'play'} />}
      </button>
      {loading && (
        <span className="loading" role="status" aria-label="Carregando" />
      )}
    </>
  );
}

/** Where it is, or how long, and the speed of a voice message under it. */
export function Clock({
  time,
  length,
  voice,
  playing,
}: {
  time: number;
  length: number;
  voice: boolean;
  playing: Playing | null;
}) {
  return (
    <span className="clock">
      <span
        className="length"
        // As wide as it gets, so the wave stays as it is.
        style={{ minWidth: `${duration(length).length}ch` }}
      >
        {length > 0 && duration(time || length)}
      </span>
      {voice && playing?.playing && (
        <button
          type="button"
          className="rate"
          aria-label={`Velocidade ${playing.rate}×`}
          title="Velocidade"
          onClick={() => player.faster()}
        >
          {String(playing.rate).replace('.', ',')}×
        </button>
      )}
    </span>
  );
}
