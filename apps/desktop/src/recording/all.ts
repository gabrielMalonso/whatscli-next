import { holdClosing } from '../bridge.ts';
import { openMicrophone } from './microphone.ts';
import { Recordings } from './recordings.ts';

/** Whether the next recording goes without the noise. */
let clean = false;
export const takeNoiseOut = (on: boolean): void => {
  clean = on;
};

export const recordings = new Recordings(
  openMicrophone,
  holdClosing('recording'),
  () => clean,
);
