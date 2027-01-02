import type { Contact } from 'baileys';
import { refuse } from './errors.js';
import { isLid } from './identity.js';
import type { perform as performOperation } from './operations.js';
import { ownJids } from './own-jids.js';
import type { Command } from './protocol.js';
import type { callControl } from './runtime-call-control.js';
import type { Execution, PerformArgs } from './runtime-message-writes.js';
import type { SendRoute } from './send-route.js';
import type { Store } from './store.js';

type Source = {
  store: Store;
  me: () => Contact | undefined;
  perform: (
    state: Execution,
    ...args: PerformArgs
  ) => ReturnType<typeof performOperation>;
  /** The same object as the sends, or one key could be used twice at once. */
  sendPreparation: {
    pending: Map<string, Promise<void>>;
    route: (jid: string) => Promise<SendRoute>;
  };
  validateTarget: (named: string, sending: true) => void;
  calls: Pick<
    ReturnType<typeof callControl>,
    'checkFree' | 'place' | 'ready' | 'sign'
  >;
};

/** `call-start`: a call is a send, with its key, its checks and its record. */
export function callStart({
  store,
  me,
  perform,
  sendPreparation,
  validateTarget,
  calls,
}: Source) {
  /** The route of a send, but only a proven one: the engine calls a LID. */
  async function callee(jid: string): Promise<string> {
    if (isLid(jid)) return jid;
    const route = await sendPreparation.route(jid);
    if (route.status !== 'proven' || store.hasMappingConflict(jid, route.jid))
      refuse(
        'route-unproven',
        'WhatsApp did not confirm the LID of this number; nobody was called',
      );
    return route.jid;
  }
  return async (
    { key, jid }: Extract<Command, { command: 'call-start' }>,
    state: Execution,
  ) => {
    calls.sign();
    const operation = { kind: 'call' as const, jid };
    let peer = jid;
    const request = await perform(
      state,
      key,
      operation,
      () => {
        validateTarget(jid, true);
        if (ownJids(me()).includes(jid))
          refuse('own-number', 'An account cannot call itself');
        calls.checkFree();
      },
      () => calls.place(key, peer),
      {
        ...sendPreparation,
        prepare: async () => {
          peer = await callee(jid);
          await calls.ready();
          return operation;
        },
      },
    );
    const call = request.callId && store.calls.view(request.callId);
    return { request, call: call || null };
  };
}
