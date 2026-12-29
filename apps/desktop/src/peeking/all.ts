import { call } from '../bridge.ts';
import { Glances } from './glances.ts';

export const glances = new Glances(call);
