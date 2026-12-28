import assert from 'node:assert/strict';
import type { BinaryNode, ChatMutation, WAPatchCreate, proto } from 'baileys';
import type { AppStateNotice } from '../../src/app-state.js';

/**
 * The SDK side of `config.onAppState` for a fake socket, called as the pinned
 * SDK calls it (the `app-state-*` SDK shape fixtures pin that).
 */
export function appStateSeam() {
  let onAppState: ((notice: AppStateNotice) => void) | undefined;
  const notify = (notice: AppStateNotice) => {
    assert.ok(onAppState, 'The runtime did not register onAppState');
    onAppState(notice);
  };
  return {
    notify,
    connect(config: { onAppState?: (notice: AppStateNotice) => void }) {
      onAppState = config.onAppState;
    },
    /** The server's reply to an own patch that asked for `version`. */
    reply(
      patch: WAPatchCreate,
      version: number,
      reply: BinaryNode = patchReply(version),
    ) {
      notify({ kind: 'patch-response', patch, version, reply });
    },
    /** A committed page of actions from the account's other devices. */
    sync(
      version: number,
      mutations: ChatMutation[],
      { initialSync = false } = {},
    ) {
      notify({
        kind: 'sync',
        collection: 'regular_low',
        version,
        initialSync,
        mutations,
      });
    },
  };
}

/** The server's IQ result; without a version it names no collection at all. */
export function patchReply(
  version?: number | string,
  attrs: Record<string, string> = {},
  content: BinaryNode[] = [],
): BinaryNode {
  return {
    tag: 'iq',
    attrs: { id: 'fictional-iq', type: 'result', from: 's.whatsapp.net' },
    ...(version === undefined
      ? {}
      : {
          content: [
            {
              tag: 'sync',
              attrs: {},
              content: [
                {
                  tag: 'collection',
                  attrs: {
                    name: 'regular_low',
                    version: String(version),
                    ...attrs,
                  },
                  content,
                },
              ],
            },
          ],
        }),
  };
}

/** What an own patch asks for, read from the patch itself. */
export function patchIntent({ type, index, syncAction }: WAPatchCreate) {
  assert.equal(type, 'regular_low');
  const [name, jid] = index;
  const { archiveChatAction: archive, markChatAsReadAction: read } = syncAction;
  assert.ok(name === 'archive' ? archive : name === 'markChatAsRead' && read);
  return {
    command: archive ? ('archive' as const) : ('mark-read' as const),
    jid,
    value: archive ? archive.archived : read!.read,
    range: (archive ?? read)!.messageRange,
  };
}

/** A decoded read or archive action of another device. */
export function mutation(
  action: { read: boolean } | { archived: boolean },
  jid: string,
  extra: {
    timestamp?: number;
    messageRange?: proto.SyncActionValue.ISyncActionMessageRange;
  } = {},
): ChatMutation {
  const { timestamp, messageRange } = extra;
  const body = { ...action, ...(messageRange ? { messageRange } : {}) };
  const isRead = 'read' in action;
  return {
    index: [isRead ? 'markChatAsRead' : 'archive', jid],
    syncAction: {
      value: {
        ...(timestamp === undefined ? {} : { timestamp }),
        ...(isRead
          ? { markChatAsReadAction: body }
          : { archiveChatAction: body }),
      },
    },
  };
}
