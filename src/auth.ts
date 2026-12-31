import { initAuthCreds, proto } from 'baileys';
import type {
  AuthenticationCreds,
  AuthenticationState,
  SignalDataTypeMap,
  SignalKeyStore,
} from 'baileys';
import { isStatusSecret } from './status-posts.js';
import { decodeAuth, encode } from './store.js';
import type { Store } from './store.js';

/**
 * What the SDK keeps for one linked device. It means nothing to another device of the same account,
 * which gets its own. The pairs of number and LID, the trust tokens and the secrets of the messages
 * are of the account, and stay.
 */
const DEVICE_KEYS = [
  'pre-key',
  'session',
  'sender-key',
  'sender-key-memory',
  'app-state-sync-key',
  'app-state-sync-version',
  'device-list',
  'identity-key',
] as const satisfies (keyof SignalDataTypeMap)[];

/** Web pairing installs a signed account; the SDK's separate registered flag can remain false. */
export function hasLinkedCredentials(
  creds: Pick<AuthenticationCreds, 'account' | 'me'>,
): boolean {
  return Boolean(creds.account && creds.me?.id);
}

export function sqliteAuth(store: Store): {
  state: AuthenticationState;
  save: (update: Partial<AuthenticationCreds>) => void;
  /**
   * Puts another linked device of the same account in the place of the old one, with what `along`
   * writes: all of it, or nothing.
   */
  replace: (next: AuthenticationCreds, along: () => void) => void;
} {
  const creds =
    store.get<AuthenticationCreds>('auth', 'creds') ?? initAuthCreds();
  store.set('auth', 'creds', creds);
  const keys: SignalKeyStore = {
    get<T extends keyof SignalDataTypeMap>(category: T, ids: string[]) {
      const result: Record<string, SignalDataTypeMap[T]> = {};
      const entries = store.getMany<SignalDataTypeMap[T]>(category, ids);
      for (const [id, value] of entries) {
        // The SDK requires a protobuf instance for this one persisted key category.
        result[id] = (
          category === 'app-state-sync-key'
            ? proto.Message.AppStateSyncKeyData.fromObject(
                value as proto.Message.IAppStateSyncKeyData,
              )
            : value
        ) as SignalDataTypeMap[T];
      }
      return result;
    },
    // Lets the SDK delete message secrets of cleared or deleted chats from SQLite too.
    async *listIds(category) {
      yield* store.ids(category);
    },
    set(data) {
      store.transaction(() => {
        for (const [category, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries)) {
            // Statuses are not stored; a null still deletes an older secret.
            if (value && isStatusSecret(category, id)) continue;
            store.set(category, id, value);
            if (category === 'lid-mapping') store.observeSdkMapping(id, value);
          }
        }
      });
    },
  };
  return {
    state: { creds, keys },
    save(update) {
      Object.assign(creds, update);
      store.set('auth', 'creds', creds);
    },
    replace(next, along) {
      // Of its own: the SDK goes on changing the one that it has.
      const copy = decodeAuth<AuthenticationCreds>(encode(next));
      store.transaction(() => {
        for (const category of DEVICE_KEYS)
          store.db
            .prepare('DELETE FROM values_store WHERE category=?')
            .run(category);
        store.set('auth', 'creds', copy);
        along();
      });
      for (const field of Object.keys(creds))
        delete creds[field as keyof AuthenticationCreds];
      Object.assign(creds, copy);
    },
  };
}
