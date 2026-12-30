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
  if (code === 'INVALID_ARGUMENT') return 'Atualize o runtime desta conta.';
  return (code && text(failure?.message)) || 'Não deu para abrir a conversa.';
}

/**
 * What "Conversar" does, wherever it is: goes to the chat that is there, or begins one once
 * WhatsApp confirms the number. One question at a time. `key` tells which button it was, where
 * there are several.
 */
export function useOpening(
  { account, status, online }: AccountView,
  onChat: (jid: string) => void,
) {
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ key: string; why: string } | null>(
    null,
  );
  /** Closed meanwhile, an answer opens nothing. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const open = async (whom: Reached, key = '') => {
    if (asking !== null) return;
    setAsking(key);
    setProblem(null);
    try {
      const connected = status === 'connected' && !!online;
      const jid = await reach(call, account, whom, {
        connected,
        wanted: () => here.current,
      });
      if (!here.current) return;
      if (jid) onChat(jid);
      else setProblem({ key, why: 'O WhatsApp não confirmou este número.' });
    } catch (error) {
      setProblem({ key, why: whyNot(error) });
    }
    setAsking(null);
  };
  return { open, asking, problem };
}
