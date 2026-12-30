import { holdClosing } from '../bridge.ts';
import { openMicrophone } from './microphone.ts';
import { Recordings } from './recordings.ts';
import type { Taste } from './recordings.ts';

let taste: Taste = { clean: false, volume: 0 };
/** How the next recording is made. */
export const recordAs = (chosen: Taste): void => {
  taste = chosen;
};
/** As it is now, also while the person moves it. */
export const volumeNow = (): number => taste.volume;

export const recordings = new Recordings(
  openMicrophone,
  holdClosing('recording'),
  () => taste,
);
