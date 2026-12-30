import { jidNormalizedUser } from 'baileys';
import type { AuthenticationCreds, Contact } from 'baileys';
import type { StoreRecords } from './store-types.js';

/** The linked account as its credentials name it. */
export type Account = Pick<Contact, 'id' | 'lid'> | null | undefined;

/**
 * The number and the LID of the account, without a device. Either can be
 * missing: a caller for which a missing one could pass for another person must
 * ask for both, as `message-receipts.ts` does.
 */
export const ownJids = (me: Account): string[] =>
  [me?.id, me?.lid].flatMap((jid) => (jid && jidNormalizedUser(jid)) || []);

/** The same, from the credentials stored here. */
export const storedOwnJids = (store: Pick<StoreRecords, 'get'>): string[] =>
  ownJids(store.get<Pick<AuthenticationCreds, 'me'>>('auth', 'creds')?.me);
