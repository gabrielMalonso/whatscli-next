import type { BaileysEventMap, WAPatchCreate, WASocket } from 'baileys';
import {
  chatAppStateAction,
  deletedGroupMessage,
  patchResponse,
  pinAction,
  starAction,
} from './app-state.js';
import type { AppStateNotice, AppStatePatchResponse } from './app-state.js';
import { noteSyncedPatch } from './chat-changes.js';
import type { Store } from './store.js';

type Source = {
  store: Pick<
    Store,
    | 'transaction'
    | 'recordAppStateResponse'
    | 'recordAppStateChatAction'
    | 'chatPins'
    | 'stars'
    | 'get'
    | 'set'
  >;
  /** Writes what a socket observed, unless another one already replaced it. */
  persistAs: (token: object, action: () => void) => void;
  /** The open socket, or a refusal. */
  connected: () => WASocket;
  /** The token of the current socket. */
  owner: () => object | undefined;
};

type OwnPatch = {
  key: string;
  response?: AppStatePatchResponse;
  /** For a patch that goes along with that of the request, whose answer is not its own. */
  accepted?: ((response: AppStatePatchResponse) => void) | undefined;
};

/** One patch for the state of a chat, in the list that `sendChanges` sends. */
export type ChatPatch = {
  key: string;
  /** Asked for right before it leaves; nothing when it must not leave any more. */
  patch: () => WAPatchCreate | undefined;
  accepted?: OwnPatch['accepted'];
  /** With what WhatsApp answered, or with the error when no usable answer came. */
  done: (error: unknown, response?: AppStatePatchResponse) => void;
};

/**
 * Sends the CLI's read, archive, pin, star and deletion patches, and keeps the server's answers to
 * them and every read or archive action that syncs, from any device.
 */
export function appStateEvidence({
  store,
  persistAs,
  connected,
  owner,
}: Source) {
  /** The CLI's own app-state patches, matched to the SDK's notices by identity. */
  const ownPatches = new WeakMap<WAPatchCreate, OwnPatch>();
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
        store.transaction(() => {
          if (!sent.accepted) store.recordAppStateResponse(response);
          else if (response.status === 'version-matched')
            sent.accepted(response);
        }),
      );
      return;
    }
    const { collection, version, initialSync, mutations } = notice;
    for (const mutation of mutations) {
      const deleted = deletedGroupMessage(mutation);
      if (!deleted) continue;
      const announced =
        deletionAuthors.get(token) ?? new Map<string, Set<string>>();
      deletionAuthors.set(token, announced);
      const message = `${deleted.remoteJid} ${deleted.id}`;
      const authors = announced.get(message) ?? new Set<string>();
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
    // The versions of another collection do not compare with these.
    const pins =
      collection === 'regular_low'
        ? mutations.flatMap((mutation) => pinAction(mutation) ?? [])
        : [];
    const stars = mutations.flatMap((mutation) => starAction(mutation) ?? []);
    persistAs(token, () =>
      store.transaction(() => {
        for (const mutation of mutations) noteSyncedPatch(store, mutation);
        for (const action of actions) store.recordAppStateChatAction(action);
        for (const { jid, pinned, timestamp } of pins)
          store.chatPins.changed(jid, pinned, version, timestamp);
        for (const star of stars)
          store.stars.changed(star, collection, version);
      }),
    );
  }
  /**
   * Sends one read, archive, pin, star or deletion patch. The SDK resolving is not enough: without a
   * usable server reply the outcome is uncertain, so this rejects. Then the
   * committed patch itself is the SDK's local evidence (`sdk-local-echo`).
   */
  async function sendChatPatch(
    key: string,
    patch: WAPatchCreate,
    accepted?: OwnPatch['accepted'],
  ): Promise<AppStatePatchResponse> {
    const current = connected();
    const token = owner();
    const sent: OwnPatch = { key, accepted };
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
    return response;
  }
  /**
   * The one place that sends the changes of archive, read and pin, which are all
   * in the same collection. One patch each, in order: the SDK takes no list yet.
   */
  async function sendChanges(changes: ChatPatch[]): Promise<void> {
    for (const { key, patch, accepted, done } of changes) {
      const next = patch();
      if (!next) continue;
      let error: unknown;
      let response: AppStatePatchResponse | undefined;
      try {
        response = await sendChatPatch(key, next, accepted);
      } catch (cause) {
        error = cause;
      }
      done(error, response);
    }
  }
  return { observeAppState, sendChatPatch, sendChanges, withDeletionAuthors };
}
