import { useEffect, useRef, useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import { record } from '../json.ts';
import { text } from '../list/rows.ts';
import { reach } from './someone.ts';
import type { Reached } from './someone.ts';

/** Why the number could not be asked for. The bridge has words for its own failures. */
function whyNot(error: unknown): string {
  const failure = record(error);
  const code = text(failure?.code);
  if (code === 'PRECONDITION_FAILED') return 'Sem conexão com o WhatsApp.';
  if (code === 'NO_ANSWER') return 'Não deu para saber agora.';
  if (code === 'INVALID_ARGUMENT') return 'Esta conta precisa ser atualizada.';
  return (code && text(failure?.message)) || 'Não deu para abrir a conversa.';
}

/**
 * What "Conversar" does, wherever it is: goes to the chat that is there, or begins one once
 * WhatsApp confirms the number. One question at a time. `key` tells which button it was, where
 * there are several, and `by` which account asks, where that is not always the same.
 */
export function useOpening(
  account: AccountView,
  onChat: (jid: string, account: string) => void,
) {
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ key: string; why: string } | null>(
    null,
  );
  /** Takes back the click that still waits for its answer, which then opens nothing. */
  const giveUp = useRef<(() => void) | null>(null);
  useEffect(() => () => giveUp.current?.(), []);
  const open = async (whom: Reached, key = '', by = account) => {
    if (asking !== null) return;
    // The answer can take long, and who does something else meanwhile stays where they are.
    let wanted = true;
    const stop = new AbortController();
    const end = () => {
      wanted = false;
      stop.abort();
      giveUp.current = null;
      setAsking(null);
    };
    const onOther = (event: Event) => {
      const { target } = event;
      // Pressed again, what is busy with it changes nothing. Any other key there is something else.
      const presses =
        !(event instanceof KeyboardEvent) || ['Enter', ' '].includes(event.key);
      const same =
        target instanceof Element && target.closest('[aria-busy="true"]');
      if (!presses || !same) end();
    };
    const listening = { capture: true, signal: stop.signal };
    window.addEventListener('pointerdown', onOther, listening);
    window.addEventListener('keydown', onOther, listening);
    giveUp.current = end;
    setAsking(key);
    setProblem(null);
    try {
      const connected = by.status === 'connected' && !!by.online;
      const jid = await reach(call, by.account, whom, {
        connected,
        wanted: () => wanted,
      });
      if (!wanted) return;
      end();
      if (jid) onChat(jid, by.account);
      else setProblem({ key, why: 'O WhatsApp não confirmou este número.' });
    } catch (error) {
      if (!wanted) return;
      end();
      setProblem({ key, why: whyNot(error) });
    }
  };
  return { open, cancel: () => giveUp.current?.(), asking, problem };
}
