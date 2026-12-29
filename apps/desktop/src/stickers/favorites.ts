import type { Doing } from '../actions/doing.ts';
import { call } from '../bridge.ts';
import { newFavoring } from './favoring.ts';
import type { Favoring } from './favoring.ts';

/** The hearts of one account, with the words of all that is done in it. */
export const favoringOf = (account: string, doing: Doing): Favoring =>
  (doing.favoring ??= newFavoring(account, doing, call));
