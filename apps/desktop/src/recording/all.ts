import { holdClosing } from '../bridge.ts';
import { openMicrophone } from './microphone.ts';
import { Recordings } from './recordings.ts';

export const recordings = new Recordings(
  openMicrophone,
  holdClosing('recording'),
);
