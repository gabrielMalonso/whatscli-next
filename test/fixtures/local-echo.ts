import assert from 'node:assert/strict';
import { chatModificationToAppPatch, getChatAppStateAction } from 'baileys';
import type { ChatAppStateAction, WASocket } from 'baileys';

/** Build the event the SDK emits for a chat change this client just made. */
export function localEcho(
  mod: Parameters<WASocket['chatModify']>[0],
  jid: string,
  version: number,
  requestId: string,
): ChatAppStateAction {
  const patch = chatModificationToAppPatch(mod, jid);
  const action = getChatAppStateAction(
    { index: patch.index, syncAction: { value: patch.syncAction } },
    { source: 'local-echo', collection: 'regular_low', version, requestId },
  );
  assert.ok(action);
  return action;
}
