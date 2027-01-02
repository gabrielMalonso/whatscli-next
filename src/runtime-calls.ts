import type { BinaryNode, WASocket } from 'baileys';
import { callControl } from './runtime-call-control.js';
import type { Store } from './store.js';

type Control = Parameters<typeof callControl>[0];

/** The calls of the account: writes down those of each socket, and makes and answers its own. */
export function callLog({
  store,
  clock,
  fatal,
  me,
  allowedJid,
  requireAllowedJid,
  // Loaded apart: in the bundle, the CLI would otherwise load the SDK with it.
  createEngine = async (...args) =>
    (await import('./call-engine.js')).createCallEngine(...args),
  ...rest
}: Omit<Control, 'store' | 'isAllowed' | 'settle' | 'createEngine'> & {
  /** Only tests have another. */
  createEngine: Control['createEngine'] | undefined;
  store: Control['store'] & Pick<Store, 'halves'>;
  /** As in `chatWrites`; the JID of a call is most often the other one of the person. */
  allowedJid: string | undefined;
  requireAllowedJid: boolean | undefined;
}) {
  let cancel: (() => void) | undefined;
  function settle(restarted = false): void {
    cancel?.();
    cancel = undefined;
    const wait = store.calls.settle(clock.now(), restarted);
    if (wait === undefined) return;
    cancel = clock.schedule(() => {
      try {
        settle();
      } catch {
        fatal();
      }
    }, wait);
  }
  const { join, stop, ...control } = callControl({
    ...rest,
    store,
    clock,
    fatal,
    me,
    createEngine,
    isAllowed: (jid) =>
      allowedJid === undefined
        ? !requireAllowedJid
        : store.halves(jid).includes(allowedJid),
    settle: () => settle(),
  });
  return {
    ...control,
    /** After a start: what ended meanwhile was not seen. */
    resume: () => settle(true),
    /**
     * Writes each stanza down before it is confirmed, whoever confirms it, as WhatsApp never sends it
     * again. Then the engine gets those of the calls that are for it.
     */
    follow(
      sock: Pick<WASocket, 'ws'> & Parameters<typeof join>[0],
      persist: (action: () => void) => void,
    ): void {
      join(sock);
      sock.ws.on('CB:call', (node: BinaryNode) =>
        persist(() => {
          if (
            store.transaction(() =>
              store.calls.observe(node, me(), clock.now()),
            )
          )
            settle();
        }),
      );
    },
    stop() {
      cancel?.();
      cancel = undefined;
      return stop();
    },
  };
}
