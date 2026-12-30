import { Icon } from '../list/icons.tsx';
import './speaker.css';

/** Of the sound of a sticker: not asked for, on its way, heard, or it did not come. */
export type State = 'still' | 'waits' | 'sounds' | 'fails';

/** What a click does, for who does not see it. `of` is the sticker. */
export const speakerWords = (
  state: State,
  trouble: string | null,
  of: string,
): string =>
  trouble
    ? `${trouble}. Tentar de novo`
    : state === 'still'
      ? `Tocar o som ${of}`
      : `Parar o som ${of}`;

/** The mark of a sticker that has a sound, on its corner. It takes no click by itself. */
export const Speaker = ({
  state = 'still',
  trouble = null,
}: {
  state?: State;
  trouble?: string | null;
}) => (
  <span className="speaker" data-state={state}>
    {trouble && <span role="status">{trouble}</span>}
    {state === 'fails' ? (
      <Icon name="silent" />
    ) : (
      <span className="drawn">
        <Icon name="speaker" />
        <Icon name="waves" tone="waves" />
      </span>
    )}
  </span>
);
