import { useEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { hasGroqKey, openAddress, setGroqKey } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { failureOf } from '../media/files.ts';
import { transcripts } from '../media/Transcript.tsx';
import { Option } from './controls.tsx';

/** The name of the section. */
export const transcribing = 'Transcrição';

const newKey = 'https://console.groq.com/keys';

/** The key only goes in: nothing here can read it back, only hear whether there is one. */
export function Transcribing({
  asked,
  onClose,
}: {
  /** Not null when a click in a conversation needs a key: with it, the person goes back there. */
  asked: string | null;
  onClose: () => void;
}) {
  /** Null until it is known. */
  const [kept, setKept] = useState<boolean | null>(null);
  const [typing, setTyping] = useState(asked !== null);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    hasGroqKey().then(setKept, (error: unknown) => {
      setKept(false);
      setProblem(failureOf(error).reason);
    });
  }, []);
  const asks = typing || kept === false;
  useEffect(() => {
    if (typing) field.current!.focus();
  }, [typing]);
  const change = async (key: string | null) => {
    try {
      await setGroqKey(key);
      transcripts.keyChanged();
      setProblem('');
      setKept(key !== null);
      setTyping(false);
      if (key !== null && asked !== null) onClose();
    } catch (error) {
      setProblem(failureOf(error).reason);
    }
  };
  const keep = (event: SubmitEvent) => {
    event.preventDefault();
    const { value } = field.current!;
    // It does not stay on the page, whatever comes of it.
    field.current!.value = '';
    void change(value);
  };
  const create = () => {
    openAddress(newKey).catch(() =>
      setProblem('Não foi possível abrir o link.'),
    );
  };
  return (
    <>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="box">
        {asks ? (
          <form className="key" onSubmit={keep}>
            <Option icon="key" label="Chave" full="Chave da Groq">
              <input
                ref={field}
                type="password"
                aria-label="Chave da Groq"
                placeholder="Cole a chave da Groq"
                autoComplete="off"
                spellCheck={false}
                required
              />
              <button type="submit" className="main">
                Guardar
              </button>
              <Act name="Criar uma chave na Groq" icon="out" onClick={create} />
              {kept && (
                <Act
                  name="Cancelar"
                  icon="close"
                  onClick={() => setTyping(false)}
                />
              )}
            </Option>
          </form>
        ) : (
          kept && (
            <Option
              icon="key"
              label="Chave guardada"
              full="Chave da Groq guardada"
            >
              <Act
                name="Trocar a chave"
                icon="edit"
                onClick={() => setTyping(true)}
              />
              <Act
                name="Apagar a chave"
                icon="trash"
                onClick={() => void change(null)}
              />
            </Option>
          )
        )}
      </div>
    </>
  );
}

function Act({
  name,
  icon,
  onClick,
}: {
  name: string;
  icon: IconName;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="only-icon"
      aria-label={name}
      title={name}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}
