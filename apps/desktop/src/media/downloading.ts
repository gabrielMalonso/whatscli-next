import {
  cancelMedia,
  chooseDownloads,
  holdClosing,
  placeForSeveral,
  saveMedia,
  showDownloads,
} from '../bridge.ts';
import { toasts } from '../toasts/all.ts';
import { Downloads } from './downloads.ts';
import { Saves } from './saves.ts';

/** Of all the accounts. They go on when the person leaves the chat. */
export const saves = new Saves(saveMedia, cancelMedia);
export const downloads = new Downloads(saves, toasts, {
  show: showDownloads,
  choose: chooseDownloads,
  place: placeForSeveral,
  hold: holdClosing('download'),
});
