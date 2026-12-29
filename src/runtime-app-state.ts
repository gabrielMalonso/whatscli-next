import type { BaileysEventMap, WAPatchCreate, WASocket } from 'baileys';
import {
  chatAppStateAction,
  deletedGroupMessage,
  patchResponse,
} from './app-state.js';
import type { AppStateNotice, AppStatePatchResponse } from './app-state.js';
import type { Store } from './store.js';

type Source = {
  store: Pick<
    Store,
    'transaction' | 'recordAppStateResponse' | 'recordAppStateChatAction'
  >;
  /** Writes what a socket observed, unless another one already replaced it. */
  persistAs: (token: object, action: () => void) => void;
  /** The open socket, or a refusal. */
  connected: () => WASocket;
  /** The token of the current socket. */
  owner: () => object | undefined;
};

/**
 * Sends the CLI's read, archive and deletion patches, and keeps the server's answers to
 * them and every read or archive action that syncs, from any device.
 */
export function appStateEvidence({
  store,
  persistAs,
  connected,
  owner,
}: Source) {
  /** The CLI's own app-state patches, matched to the SDK's notices by identity. */
  const ownPatches = new WeakMap<
    WAPatchCreate,
    { key: string; response?: AppStatePatchResponse }
  >();
  /** Authors of the group deletions a socket announced, until its event for each. */
  const deletionAuthors = new WeakMap<object, Map<string, Set<string>>>();
  /** The SDK's deletion event, with the authors it left out. */
  function withDeletionAuthors(
    token: object,
    event: BaileysEventMap['messages.delete'],
  ): BaileysEventMap['messages.delete'] {
    const announced = deletionAuthors.get(token);
    if (!('keys' in event) || !announced) return event;
    return {
      keys: event.keys.flatMap((key) => {
        const message = `${key.remoteJid} ${key.id}`;
        const authors = announced.get(message);
        if (key.fromMe !== false || key.participant || !authors) return [key];
        announced.delete(message);
        return [...authors].map((participant) => ({ ...key, participant }));
      }),
    };
  }
  /**
   * The SDK's app-state notices, before the chat events of the same actions.
   * Only projections reach the store: a notice carries raw SDK data.
   */
  function observeAppState(token: object, notice: AppStateNotice): void {
    if (notice.kind === 'patch-response') {
      const sent = ownPatches.get(notice.patch);
      if (!sent) return;
      const { patch, version, reply } = notice;
      const response = patchResponse(patch, version, reply, sent.key);
      if (!response) return;
      sent.response = response;
      persistAs(token, () =>
        store.transaction(() => store.recordAppStateResponse(response)),
      );
      return;
    }
    const { collection, version, initialSync, mutations } = notice;
    for (const mutation of mutations) {
      const deleted = deletedGroupMessage(mutation);
      if (!deleted) continue;
      const announced = deletionAuthors.get(token) ?? new Map();
      deletionAuthors.set(token, announced);
      const message = `${deleted.remoteJid} ${deleted.id}`;
      const authors = announced.get(message) ?? new Set();
      announced.set(message, authors.add(deleted.participant!));
    }
    const context = {
      source: 'sync',
      collection,
      version,
      initialSync,
    } as const;
    // Projected before persisting: only a local write failure is fatal.
    const actions = mutations.flatMap(
      (mutation) => chatAppStateAction(mutation, context) ?? [],
    );
    persistAs(token, () =>
      store.transaction(() => {
        for (const action of actions) store.recordAppStateChatAction(action);
      }),
    );
  }
  /**
   * Sends one read, archive or deletion patch. The SDK resolving is not enough: without a
   * usable server reply the outcome is uncertain, so this rejects. Then the
   * committed patch itself is the SDK's local evidence (`sdk-local-echo`).
   */
  async function sendChatPatch(
    key: string,
    patch: WAPatchCreate,
  ): Promise<void> {
    const current = connected();
    const token = owner();
    const sent: { key: string; response?: AppStatePatchResponse } = { key };
    ownPatches.set(patch, sent);
    await current.appPatch(patch);
    const { response } = sent;
    if (!response) throw new Error('No usable app-state response');
    const echo = chatAppStateAction(
      { index: patch.index, syncAction: { value: patch.syncAction } },
      {
        source: 'local-echo',
        collection: patch.type,
        version: response.version,
        requestId: key,
      },
    );
    if (token && echo)
      persistAs(token, () =>
        store.transaction(() => store.recordAppStateChatAction(echo)),
      );
  }
  return { observeAppState, sendChatPatch, withDeletionAuthors };
}
