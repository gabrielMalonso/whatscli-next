import { useState } from 'react';
import { Icon } from '../list/icons.tsx';
import { heartWords } from './favoring.ts';
import type { Look } from './favoring.ts';
import './heart.css';

/** Whether a sticker is among the favorites of WhatsApp. A click changes it, and sends nothing. */
export function Heart({
  look,
  name,
  onPress,
}: {
  look: Look;
  name?: string;
  onPress: () => void;
}) {
  const [was, setWas] = useState(look);
  const [lights, setLights] = useState(false);
  if (look !== was) {
    setWas(look);
    // It goes on when the answer comes, which can be before its end.
    setLights(look === 'lit' || (lights && look === 'on'));
  }
  const on = look !== 'off';
  const says = heartWords(on, name);
  return (
    <button
      type="button"
      className={`heart only-icon${on ? ' on' : ''}${lights ? ' lights' : ''}`}
      tabIndex={-1}
      aria-label={says}
      title={says}
      onClick={onPress}
      onAnimationEnd={({ animationName }) => {
        if (animationName === 'heart-stays') setLights(false);
      }}
    >
      <Icon name="heart" />
      {lights && <Icon name="heart" tone="echo" />}
    </button>
  );
}
