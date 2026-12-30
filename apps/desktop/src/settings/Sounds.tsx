import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { volumeNow } from '../recording/all.ts';
import { microphones, openMicrophone } from '../recording/microphone.ts';
import type { Close } from '../recording/microphone.ts';
import { whyNot } from '../recording/recordings.ts';
import { Icon } from '../list/icons.tsx';
import { ribbon } from '../media/shape.ts';
import { Option, Switch } from './controls.tsx';
import type { Use } from './controls.tsx';
import { Flow } from './level.ts';
import { Rate } from './Rate.tsx';
import { Transcribing } from './Transcribing.tsx';
import './sounds.css';

/** The section that has the microphone, and the key of Groq. */
export const sounding = 'Áudio';

/** Of the level, for a screen reader. */
const steps = 18;

/** Listens only while it is on screen: in a narrow window the sections can be in its place. */
function useListening(microphone: string, waits: boolean) {
  const meter = useRef<HTMLDivElement>(null);
  const wave = useRef<SVGPathElement>(null);
  const [seen, setSeen] = useState(false);
  const [lit, setLit] = useState(0);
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
    const flow = new Flow(wave.current!);
    if (!seen || waits) return;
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
      setLit(0);
      flow.clear();
      setProblem(whyNot(error));
    };
    const start = async () => {
      // As loud as it would be sent, but with the noise, which the filter takes out later.
      const opened = await openMicrophone(
        false,
        volumeNow,
        {
          packet: () => {},
          level: (level) => {
            if (gone || lost) return;
            setLit(Math.round(level * steps));
            flow.hear(level);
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
      flow.clear();
      givenUp.abort();
      devices?.removeEventListener('devicechange', onChange);
      void close?.();
    };
  }, [seen, waits, microphone]);
  return { meter, wave, lit, problem, names };
}

/** In dB. */
const loudest = 30;

/** How much louder the next recording is. The level above shows it as it moves. */
function Gain({ values: { recordingVolume }, set }: Use) {
  const said = recordingVolume ? `+${recordingVolume} dB` : '0 dB';
  const part = { '--part': recordingVolume / loudest } as CSSProperties;
  return (
    <Option icon="audio" label="Volume da gravação">
      <span className="gain">
        <input
          type="range"
          aria-label="Volume da gravação"
          aria-valuetext={said}
          max={loudest}
          style={part}
          value={recordingVolume}
          onChange={(event) =>
            void set({ recordingVolume: event.target.valueAsNumber })
          }
        />
        <output>{said}</output>
      </span>
    </Option>
  );
}

/** Which of these is on: the microphone that records, how voice messages play, and their words. */
export function Sounds({
  asked,
  onAsked,
  onClose,
  ...use
}: Use & {
  /** The person came from a conversation for the key alone, and nothing listens. */
  asked: boolean;
  /** They want the rest of the page too. */
  onAsked: () => void;
  onClose: () => void;
}) {
  const { values, set } = use;
  const { microphone } = values;
  const { meter, wave, lit, problem, names } = useListening(microphone, asked);
  return (
    <>
      <h3>Microfone</h3>
      <div
        ref={meter}
        className="stage"
        role="meter"
        aria-label="Nível do microfone"
        aria-valuemin={0}
        aria-valuemax={steps}
        aria-valuenow={lit}
      >
        <svg
          className="ribbon"
          viewBox={`0 0 ${ribbon.width} ${ribbon.height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path ref={wave} />
        </svg>
      </div>
      <div className="under">
        <span className="select">
          <select
            aria-label="Microfone que grava"
            title="Microfone que grava"
            value={microphone}
            onChange={(event) => void set({ microphone: event.target.value })}
          >
            <option value="">Do sistema</option>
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
          <Icon name="menu" />
        </span>
        {asked ? (
          <button
            type="button"
            onClick={({ currentTarget }) => {
              // The button goes, and the keyboard would go with it.
              currentTarget.closest<HTMLElement>('.body')!.focus();
              onAsked();
            }}
          >
            Testar
          </button>
        ) : (
          // It comes when the microphone answers, and moves nothing under the mouse.
          <span className={problem ? 'problem' : undefined} role="alert">
            {problem}
          </span>
        )}
        {!asked && !problem && <span>Fale algo para testar</span>}
      </div>
      <Gain {...use} />
      <Switch
        {...use}
        name="reduceNoise"
        icon="wave"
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
      <h3>Velocidade ao ouvir</h3>
      <Rate {...use} />
      <h3>Transcrição</h3>
      <Transcribing asked={asked} onClose={onClose} />
    </>
  );
}
