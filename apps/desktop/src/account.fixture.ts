import type { AccountState } from './bridge.ts';

/**
 * A connected account of a test, but for what `change` says. Its name is never its id: code that
 * takes one for the other has to fail.
 */
export const accountState = (
  account: string,
  change: Partial<AccountState> = {},
): AccountState => ({
  account,
  name: `Conta ${account}`,
  host: null,
  status: 'connected',
  online: true,
  reason: null,
  command: null,
  next: null,
  keepRunning: false,
  outside: false,
  addedHere: false,
  ...change,
});
