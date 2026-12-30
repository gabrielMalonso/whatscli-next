import { getBinaryNodeChild, proto } from 'baileys';
import type {
  BaileysEventMap,
  BinaryNode,
  ChatUpdate,
  Contact,
  WAMessageKey,
  WASocket,
} from 'baileys';
import { withoutDerivedMessageEdit } from './message-edits.js';
import type { Observability } from './observability.js';
import { isUnreadCount } from './output.js';
import type { MediaService } from './media-service.js';
import { isStickerAnswer } from './sticker-links.js';
import { ownJids } from './own-jids.js';
import { ownRead } from './own-read.js';
import { withoutStatuses } from './status-posts.js';
import type { PendingChatState, Store } from './store.js';

type Source = {
  store: Store;
  /** Writes what this socket observed, unless another one already replaced it. */
  persist: (action: () => void) => void;
  issue: (name: string) => void;
  /** Whether this socket is still the current one. */
  isOwner: () => boolean;
  /** The linked account, whose receipts are its own reads. */
  me: () => Contact | undefined;
  observability: Observability;
  /** Hears that a profile picture may have changed, and what the phone answers about stickers. */
  media: Pick<MediaService, 'stickerAnswer'> & {
    pictures: Pick<MediaService['pictures'], 'notice'>;
  };
  withDeletionAuthors: (
    event: BaileysEventMap['messages.delete'],
  ) => BaileysEventMap['messages.delete'];
};

/** Stores what one socket says about chats, messages, contacts and receipts. */
export function recordChatEvents(
  current: Pick<WASocket, 'ev' | 'ws'>,
  {
    store,
    persist,
    issue,
    isOwner,
    me,
    observability,
    media,
    withDeletionAuthors,
  }: Source,
): void {
  const pictureNotice = (contact: Partial<Contact>) =>
    media.pictures.notice(contact);
  const persistAll = (action: () => void): void =>
    persist(() => store.transaction(action));
  // The SDK's app-state notices (observeAppState in runtime-app-state.ts) precede these chat events.
  // Apply accepted state before buffering can sum absolute actions with deltas.
  const emit = current.ev.emit.bind(current.ev);
  const latestCaptures = new Map<
    string,
    Partial<Record<keyof PendingChatState, number>>
  >();
  let captureOrder = 0;
  const captureChat = (
    chat: ChatUpdate,
    source: 'history' | 'snapshot' | 'update',
    settledTimes?: ReadonlySet<number>,
  ): void => {
    if (!chat.id) return;
    const jid = chat.id;
    const pendingKeys = {
      unread: store.readIntentKey(jid),
      archived: store.archiveIntentKey(jid),
    };
    // A conditional capture can activate later; a PN intent persisted after
    // this capture must not be superseded by it.
    const peerPendingKeys = store.peerPendingKeys(jid);
    const order = ++captureOrder;
    const raw = { ...chat };
    delete raw.conditional;
    const activate = (): void => {
      persistAll(() => {
        const latest = latestCaptures.get(jid) ?? {};
        const accepted = { ...raw };
        if (
          isUnreadCount(raw.unreadCount) ||
          typeof raw.markedAsUnread === 'boolean'
        ) {
          if (order > (latest.unread ?? 0)) latest.unread = order;
          else {
            delete accepted.unreadCount;
            delete accepted.markedAsUnread;
          }
        }
        if (typeof raw.archived === 'boolean') {
          if (order > (latest.archived ?? 0)) latest.archived = order;
          else delete accepted.archived;
        }
        latestCaptures.set(jid, latest);
        store.observeChat(
          accepted,
          source,
          pendingKeys,
          settledTimes,
          peerPendingKeys,
        );
      });
    };
    const conditional = chat.conditional;
    if (source === 'update' && conditional && current.ev.isBuffering())
      chat.conditional = (data) => {
        const matched = conditional(data);
        if (matched === true) activate();
        return matched;
      };
    else activate();
  };
  const projectChat = (chat: ChatUpdate): void => {
    const metadata = { ...chat };
    // State was already applied at capture, or its condition was not accepted.
    // A consolidated callback cannot apply it again or resolve a newer intent.
    delete metadata.unreadCount;
    delete metadata.markedAsUnread;
    delete metadata.archived;
    store.observeChat(metadata, 'buffered');
  };
  // The SDK already answered WhatsApp, or does it whatever happens here.
  const statusPosts = (keys: WAMessageKey[]): void =>
    persistAll(() => keys.forEach((key) => store.observeMessageKey(key)));
  current.ev.emit = (event, announced) => {
    const value = withoutStatuses(event, announced, statusPosts);
    if (value === undefined) return true;
    if (event === 'messages.update')
      return emit(
        'messages.update',
        (value as BaileysEventMap['messages.update']).map(
          withoutDerivedMessageEdit,
        ),
      );
    if (event === 'chats.update' || event === 'chats.upsert') {
      const chats = value as BaileysEventMap['chats.update' | 'chats.upsert'];
      persistAll(() => {
        for (const chat of chats)
          captureChat(chat, event === 'chats.upsert' ? 'snapshot' : 'update');
      });
    }
    if (event === 'messaging-history.set') {
      const history = value as BaileysEventMap['messaging-history.set'];
      persistAll(() => {
        const settled = store.settledTimes(history.messages);
        for (const chat of history.chats)
          if (chat.id) captureChat(chat, 'history', settled.get(chat.id));
        store.announceMessages(history.messages);
      });
    }
    // The SDK's buffer can fold it into another event of the contact.
    if (event === 'contacts.update') {
      const contacts = value as BaileysEventMap['contacts.update'];
      if (contacts.some(({ imgUrl }) => imgUrl))
        persistAll(() => contacts.forEach(pictureNotice));
    }
    // The SDK's buffer keeps only the last time of each kind.
    if (event === 'message-receipt.update')
      persistAll(() => {
        for (const {
          key,
          receipt,
        } of value as BaileysEventMap['message-receipt.update'])
          store.messageReceipts.observe(key, receipt, me());
      });
    if (event === 'messages.upsert') {
      const upsert = value as BaileysEventMap['messages.upsert'];
      const answers = upsert.messages.filter(isStickerAnswer);
      const messages = upsert.messages.filter(
        (message) => !answers.includes(message),
      );
      if (answers.length)
        persistAll(() =>
          answers.forEach((answer) => media.stickerAnswer(answer)),
        );
      if (!messages.length) return true;
      persistAll(() => store.announceMessages(messages, true));
      if (answers.length)
        return emit('messages.upsert', { ...upsert, messages });
    }
    return emit(event, value);
  };
  current.ev.on('messaging-history.set', (history) =>
    persistAll(() => {
      for (const chat of history.chats) projectChat(chat);
      for (const contact of history.contacts)
        store.observeContact(contact, 'messaging-history.set');
      for (const mapping of history.lidPnMappings ?? [])
        store.observeMapping(mapping.pn, mapping.lid, 'messaging-history.set');
      for (const message of history.messages) {
        store.voicePlays.fromHistory(message);
        store.observeMessage(message);
      }
      store.event('history-chunk', {
        chats: history.chats.length,
        messages: history.messages.length,
        progress: history.progress ?? null,
        isLatest: history.isLatest ?? null,
        syncType: history.syncType ?? null,
      });
    }),
  );
  current.ev.on('messaging-history.status', (status) =>
    persist(() => {
      store.event('history-status', status);
      if (status.status === 'paused' || !status.explicit)
        issue('history-completion-not-explicit');
    }),
  );
  current.ev.on('chats.upsert', (chats) =>
    persistAll(() => {
      for (const chat of chats) projectChat(chat);
      store.event(
        'chats.upsert',
        chats.map((chat) => ({ id: chat.id })),
      );
    }),
  );
  current.ev.on('chats.update', (chats) =>
    persistAll(() => {
      for (const chat of chats) projectChat(chat);
      store.event('chats.update', chats);
    }),
  );
  current.ev.on('chats.delete', (jids) =>
    persistAll(() => {
      // Keep historical records, but signal that their current existence is no longer known.
      for (const jid of jids) store.observeChatDeletion(jid);
      store.event('chats.delete', jids);
      store.unreadNumber.followed();
    }),
  );
  current.ev.on('messages.upsert', (event) =>
    persistAll(() => {
      for (const message of event.messages) {
        // With `requestId` it is the phone's copy of an old one, not an arrival.
        if (!event.requestId) store.voicePlays.arrived(message);
        store.observeMessage(message, true, event.type);
      }
      // A receipt absorbed into A cannot cover an untracked B later in this batch.
      for (const message of event.messages) {
        for (const receipt of message.userReceipt ?? [])
          observePerson(message.key, receipt);
      }
      store.event('messages.upsert', {
        type: event.type,
        keys: event.messages.map((message) => message.key),
      });
    }),
  );
  current.ev.on('messages.update', (updates) => {
    persistAll(() => {
      for (const { key, update } of updates) {
        store.updateMessage({ key, update });
      }
      store.event(
        'messages.update',
        updates.map(({ key, update }) => ({
          key,
          status: update.status ?? null,
        })),
      );
    });
    if (!isOwner()) return;
    for (const { key, update } of updates)
      if (update.status !== undefined) observeMessageKey(key, update.status);
  });
  // The SDK sends one with almost every message, mostly with nothing new.
  for (const source of ['contacts.upsert', 'contacts.update'] as const)
    current.ev.on(source, (contacts: Partial<Contact>[]) =>
      persistAll(() => {
        let count = 0;
        for (const contact of contacts)
          if (store.observeContact(contact, source)) count++;
        if (count) store.event('contacts-changed', { count });
      }),
    );
  current.ev.on('lid-mapping.update', (mapping) =>
    persistAll(() => {
      store.observeMapping(mapping.pn, mapping.lid, 'lid-mapping.update');
      store.event('lid-mapping', { pn: mapping.pn, lid: mapping.lid });
    }),
  );
  current.ev.on('message-receipt.update', (receipts) =>
    persistAll(() => {
      store.event('participant-receipts', receipts);
      for (const { key, receipt } of receipts) {
        observePerson(key, receipt);
        store.ownSendActivity.groupReceipt(key);
        observeMessageKey(key);
      }
    }),
  );
  // The SDK reports only an acknowledgment with an error; the plain one says that the server
  // took the message, and is the only such evidence while nobody received it.
  if (typeof current.ws?.on === 'function') {
    // Before the SDK confirms it to the server, which then never repeats it.
    for (const type of ['played', 'played-self'])
      current.ws.on(`CB:receipt,type:${type}`, (node: BinaryNode) =>
        persistAll(() => store.voicePlays.receipt(node, me())),
      );
    // The SDK leaves this one out. It says only that the account's own picture is another now, or gone.
    current.ws.on('CB:notification,type:account_sync', (node: BinaryNode) => {
      const [id] = ownJids(me());
      if (id && getBinaryNodeChild(node, 'picture'))
        persistAll(() => pictureNotice({ id, imgUrl: 'changed' }));
    });
    current.ws.on('CB:ack,class:message', (node: BinaryNode) => {
      const { from, id, error } = node.attrs;
      // The SDK knows a refusal in both forms.
      const refused = error || getBinaryNodeChild(node, 'error');
      if (!isOwner() || refused || !from || !id) return;
      const key = { remoteJid: from, id, fromMe: true };
      const status = proto.WebMessageInfo.Status.SERVER_ACK;
      persist(() => {
        store.updateMessage({ key, update: { status } });
        store.event('server-ack', { key });
      });
      observeMessageKey(key, status);
    });
  }
  function observePerson(
    key: WAMessageKey,
    receipt: BaileysEventMap['message-receipt.update'][number]['receipt'],
  ): void {
    const read = ownRead(me(), { key, receipt });
    if (read) store.observeOwnReadReceipt(read.key, read.readAt);
    store.messageReceipts.observe(key, receipt, me());
  }
  current.ev.on('messages.delete', (event) =>
    persist(() => store.deleteMessages(withDeletionAuthors(event))),
  );
  function observeMessageKey(key: WAMessageKey, status?: number | null): void {
    if (!observability.enabled) return;
    observability.record('diagnostic', {
      label: 'receipt',
      message: observability.opaque('message', key.id ?? ''),
      destination: observability.opaque('resource', key.remoteJid ?? ''),
      participant: observability.opaque('resource', key.participant ?? ''),
      fromMe: key.fromMe ?? undefined,
      // The SDK's status is evidence only; participant receipt events remain separate and unclassified.
      acceptance: status === 2 ? 'server-ack' : undefined,
      delivery: status === 3 ? 'delivered' : undefined,
      read: status === 4 ? 'read' : undefined,
      errorObserved: status === 0 ? true : undefined,
    });
  }
}
