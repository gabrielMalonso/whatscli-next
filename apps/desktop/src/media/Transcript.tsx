import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { setGroqKey, transcribe } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { safeText } from '../list/text.ts';
import { failureOf } from './files.ts';
import { closeOver, useScene } from './scene.tsx';
import { Transcripts } from './transcripts.ts';

const transcripts = new Transcripts(transcribe);

/** The words of a voice message, once the person asked for them. */
export function Transcript({ message }: { message: Message }) {
  const { account, files, connected, askKey, copy } = useScene();
  const audio = useSyncExternalStore(files.subscribe, () =>
    files.get(message.key),
  );
  const transcript = useSyncExternalStore(transcripts.subscribe, () =>
    transcripts.get(account, message),
  );
  const start = async () => {
    if (!(await transcripts.start(account, message))) askKey('missing');
  };
  if (transcript?.state === 'ready') {
    const { words } = transcript;
    return (
      <div className="transcript">
        <p dir="auto">{safeText(words) || 'Nenhuma fala reconhecida.'}</p>
        <span className="size">Transcrição automática, pode ter erros</span>
        {words && (
          <button type="button" onClick={() => copy(words)}>
            Copiar
          </button>
        )}
        <button type="button" onClick={() => askKey('kept')}>
          Chave do Groq
        </button>
      </div>
    );
  }
  const failed = transcript?.state === 'failed' ? transcript : null;
  return (
    <div className="transcript">
      {failed && (
        <span className="size" role="status">
          {failed.reason || 'Não foi possível transcrever.'}
        </span>
      )}
      {transcript?.state === 'waiting' ? (
        <span className="size" role="status">
          Transcrevendo…
        </span>
      ) : (
        // Always there, so the row does not grow when the audio comes.
        <button
          type="button"
          disabled={!connected || audio?.state !== 'ready'}
          onClick={() => void start()}
        >
          {failed ? 'Tentar de novo' : 'Transcrever'}
        </button>
      )}
      {failed?.code.startsWith('GROQ_KEY') && (
        <button type="button" onClick={() => askKey('kept')}>
          Trocar a chave
        </button>
      )}
    </div>
  );
}

/** What the person agrees to, and the key, which only goes in: nothing here can read it back. */
export function GroqKey({
  known,
  onClose,
}: {
  known: 'missing' | 'kept';
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => dialog.current!.showModal(), []);
  const change = async (key: string | null) => {
    try {
      await setGroqKey(key);
      dialog.current?.close();
    } catch (error) {
      setProblem(failureOf(error).reason);
    }
  };
  const keep = (event: FormEvent) => {
    event.preventDefault();
    const { value } = field.current!;
    // It does not stay on the page, whatever comes of it.
    field.current!.value = '';
    void change(value);
  };
  return (
    <dialog
      ref={dialog}
      className="groq"
      aria-labelledby="groq-title"
      onClose={onClose}
    >
      <form onSubmit={keep}>
        <h2 id="groq-title">Transcrever com o Groq</h2>
        <p>
          Quando você clica em “Transcrever”, aquele áudio sai deste computador
          e vai para o Groq, um serviço nos Estados Unidos. Vai só o áudio: sem
          nome, número ou conversa. Nada vai sem o seu clique.
        </p>
        <p>
          Antes, ligue “Zero Data Retention” no painel do Groq. Sem isso, ele
          pode guardar o áudio por até 30 dias. Fica em{' '}
          <span className="link">console.groq.com/settings/data-controls</span>
        </p>
        <label>
          {known === 'kept' ? 'Nova chave do Groq' : 'Chave do Groq'}
          <input
            ref={field}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
          />
        </label>
        <p className="size">
          Ela fica num arquivo só seu, neste computador, e só vai para o Groq.
        </p>
        {problem && <p role="alert">{problem}</p>}
        <footer className="transcript">
          {known === 'kept' && (
            <button type="button" onClick={() => void change(null)}>
              Apagar a chave
            </button>
          )}
          <button type="button" onClick={closeOver}>
            Fechar
          </button>
          <button type="submit">Guardar a chave</button>
        </footer>
      </form>
    </dialog>
  );
}
