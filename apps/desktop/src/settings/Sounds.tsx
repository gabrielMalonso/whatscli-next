import { useEffect, useRef, useState } from 'react';
import { microphones, openMicrophone } from '../recording/microphone.ts';
import type { Close } from '../recording/microphone.ts';
import { whyNot } from '../recording/recordings.ts';
import { Either, Option, Switch } from './controls.tsx';
import type { Use } from './controls.tsx';

const steps = Array.from({ length: 18 }, (_, step) => step);

/** Listens only while it is on screen: in a narrow window the sections can be in its place. */
function useListening(microphone: string) {
  const meter = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [names, setNames] = useState<readonly string[]>([]);
  useEffect(() => {
    let drawn = false;
    // A window that is hidden or minimized still has it in its place.
    const look = () => setSeen(drawn && !document.hidden);
    const observer = new IntersectionObserver((entries) => {
      drawn = entries.at(-1)!.isIntersecting;
      look();
    });
    observer.observe(meter.current!);
    document.addEventListener('visibilitychange', look);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
  }, []);
  useEffect(() => {
    if (!seen) return;
    let gone = false;
    let lost = false;
    let close: Close | null = null;
    const givenUp = new AbortController();
    const read = async () => {
      // A list that fails says nothing of the microphone that is open.
      const found = await microphones().catch(() => null);
      if (!gone && found)
        setNames([...new Set(found.map(({ label }) => label))]);
    };
    const failed = (error: unknown) => {
      if (gone) return;
      setLevel(0);
      setProblem(whyNot(error));
    };
    const start = async () => {
      // As the microphone hears it.
      const opened = await openMicrophone(
        false,
        {
          packet: () => {},
          level: (level) => {
            if (!gone) setLevel(level);
          },
          lost: () => {
            lost = true;
            failed(null);
            void close?.();
          },
        },
        givenUp.signal,
      );
      if (gone || lost) return void opened();
      close = opened;
      setProblem(null);
      // Only now does the system tell their names.
      await read();
    };
    start().catch(failed);
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    const onChange = () => void read();
    devices?.addEventListener('devicechange', onChange);
    return () => {
      gone = true;
      givenUp.abort();
      devices?.removeEventListener('devicechange', onChange);
      void close?.();
    };
  }, [seen, microphone]);
  return { meter, level, problem, names };
}

/** The microphone that records, and how voice messages play. */
export function Sounds(use: Use) {
  const { values, set } = use;
  const { microphone } = values;
  const { meter, level, problem, names } = useListening(microphone);
  const lit = Math.round(level * steps.length);
  return (
    <>
      <div className="box">
        <Option icon="audio" label="Microfone" full="Microfone que grava">
          <select
            aria-label="Microfone que grava"
            value={microphone}
            onChange={(event) => void set({ microphone: event.target.value })}
          >
            <option value="">Padrão</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            {microphone && !names.includes(microphone) && (
              <option value={microphone}>
                {/* Before the names arrive, nobody knows whether it is there. */}
                {microphone}
                {names.length > 0 && ' (ausente)'}
              </option>
            )}
          </select>
        </Option>
        <Option icon="wave" label="Nível" full="Nível do microfone">
          <span
            ref={meter}
            className="level"
            role="meter"
            aria-label="Nível do microfone"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={lit}
          >
            {steps.map((step) => (
              <span key={step} className={step < lit ? 'lit' : undefined} />
            ))}
          </span>
        </Option>
        <Switch
          {...use}
          name="reduceNoise"
          icon="wind"
          label="Reduzir ruído"
          full="Reduzir o ruído ao gravar"
        />
        <Switch
          {...use}
          name="speakers"
          icon="sound"
          label="Uso caixas de som"
          full="Tirar o som das caixas ao gravar"
        />
      </div>
      <div className="box">
        <Either
          {...use}
          name="voiceRate"
          icon="speed"
          label="Velocidade"
          full="Velocidade das mensagens de voz"
          options={[
            ['1', '1×'],
            ['1.5', '1,5×'],
            ['2', '2×'],
          ]}
        />
      </div>
      {/* It comes when the microphone answers: at the end, it moves nothing under the mouse. */}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
