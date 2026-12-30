import type { BaileysEventMap, WAPatchCreate, WASocket } from 'baileys';
import {
  chatAppStateAction,
  deletedGroupMessage,
  favoriteStickerAction,
  isRefusal,
  notTaken,
  patchResponse,
  pinAction,
  starAction,
} from './app-state.js';
import type { AppStateNotice, AppStatePatchResponse } from './app-state.js';
import { noteSyncedPatch } from './chat-changes.js';
import { noteFavorites } from './favorite-stickers.js';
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
    | 'db'
    | 'event'
    | 'observeContact'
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

/** The change of one state of a chat, in the list that `sendChanges` sends. */
export type ChatPatch = {
  key: string;
  /** Asked for right before each request; nothing when it must not leave any more. */
  patch: () => WAPatchCreate | undefined;
  accepted?: OwnPatch['accepted'];
  /**
   * WhatsApp has nothing of the patch that just left. With `again`, `patch` is
   * asked for once more right away; otherwise this is the end, without `done`.
   */
  notTaken: (again: boolean) => void;
  /** With what WhatsApp answered, or with the error when no usable answer came. */
  done: (error: unknown, response?: AppStatePatchResponse) => void;
};

/** How many times one call meets a change of another device before it leaves the rest for later. */
const CONFLICTS = 3;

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
          // WhatsApp never sends back what this device changed.
          const favorite = favoriteStickerAction({
            index: patch.index,
            syncAction: { value: patch.syncAction },
          });
          if (favorite && response.status === 'version-matched') {
            // One added here is known to have none. One taken out may have lost what nobody knew.
            if (favorite.favorite) favorite.link.sound ??= null;
            noteFavorites(store, [favorite], version);
          }
          // By the name that was written, as the SDK tells of the change of another device.
          const contact = patch.syncAction.contactAction;
          if (contact && response.status === 'version-matched') {
            const name = contact.fullName || contact.firstName || '';
            const id = patch.index[1]!;
            if (store.observeContact({ id, name }, 'contacts.upsert'))
              store.event('contacts-changed', { count: 1 });
          }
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
    const favorites =
      collection === 'regular_low'
        ? mutations.flatMap((mutation) => favoriteStickerAction(mutation) ?? [])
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
        noteFavorites(store, favorites, version);
      }),
    );
  }
  /**
   * Sends the CLI's own patches. The SDK resolving is not enough: without a
   * usable server reply the outcome is uncertain, and that patch has no response.
   * With one, the committed patch itself is the SDK's local evidence (`sdk-local-echo`).
   */
  async function sendOwn(
    list: (Pick<OwnPatch, 'key' | 'accepted'> & { patch: WAPatchCreate })[],
    send: (socket: WASocket) => Promise<void>,
  ): Promise<(AppStatePatchResponse | undefined)[]> {
    const current = connected();
    const token = owner();
    const sent = list.map(({ key, patch, accepted }) => {
      const own: OwnPatch = { key, accepted };
      ownPatches.set(patch, own);
      return { patch, own };
    });
    await send(current);
    return sent.map(({ patch, own: { key, response } }) => {
      const echo =
        response &&
        chatAppStateAction(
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
    });
  }
  /** Sends one star or deletion patch, and rejects without a usable answer. */
  async function sendChatPatch(
    key: string,
    patch: WAPatchCreate,
  ): Promise<AppStatePatchResponse> {
    const [response] = await sendOwn([{ key, patch }], (socket) =>
      socket.appPatch(patch),
    );
    if (!response) throw noAnswer();
    return response;
  }
  /** The same for a contact, only over the version that is followed here: see `notTaken`. */
  async function sendContact(key: string, patch: WAPatchCreate): Promise<void> {
    const [response] = await sendOwn([{ key, patch }], (socket) =>
      socket.appPatches([patch]),
    );
    if (!response) throw noAnswer();
  }
  const noAnswer = () => new Error('No usable app-state response');

  /** The end of the last list, so that each is made with what became of those before it. */
  let line: Promise<unknown> = Promise.resolve();
  /**
   * The one place that sends the changes of archive, read and pin, which are all
   * in the same collection: one request for the list. WhatsApp takes all of it or
   * nothing, so a list that is too large, or refused, is sent again in halves.
   */
  function sendChanges(changes: ChatPatch[]): Promise<void> {
    const sent = line.then(() => sendLists([changes]));
    line = sent.catch(() => undefined);
    return sent;
  }
  async function sendLists(lists: ChatPatch[][]): Promise<void> {
    let conflicts = 0;
    for (let list = lists.shift(); list; list = lists.shift()) {
      const left = list.flatMap((change) => {
        const patch = change.patch();
        return patch ? [{ change, patch }] : [];
      });
      if (!left.length) continue;
      const sent = left.map(({ change }) => change);
      let error: unknown;
      let responses: (AppStatePatchResponse | undefined)[] = [];
      try {
        responses = await sendOwn(
          left.map(({ change, patch }) => ({ ...change, patch })),
          (socket) => socket.appPatches(left.map(({ patch }) => patch)),
        );
      } catch (cause) {
        error = cause;
      }
      const reason = notTaken(error);
      if (sent.length > 1 && (reason === 'too-large' || isRefusal(error))) {
        for (const change of sent) change.notTaken(true);
        const half = Math.ceil(sent.length / 2);
        lists.unshift(sent.slice(0, half), sent.slice(half));
      } else if (reason) {
        const again = reason === 'conflict' && ++conflicts < CONFLICTS;
        for (const change of sent) change.notTaken(again);
        if (again) lists.unshift(sent);
      } else
        for (const [n, { done }] of sent.entries())
          done(error ?? (responses[n] ? undefined : noAnswer()), responses[n]);
    }
  }
  return {
    observeAppState,
    sendChatPatch,
    sendContact,
    sendChanges,
    withDeletionAuthors,
  };
}
