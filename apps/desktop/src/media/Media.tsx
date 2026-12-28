import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { bringMedia, cancelMedia } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import { clock } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { safeText } from '../list/text.ts';
import { OpenFiles } from './files.ts';
import type { File, Files, Show } from './files.ts';
import { duration, inPlace, levelsOf, ratioOf, voiceAfter } from './look.ts';
import { Player } from './player.ts';
import './media.css';

export const openFiles = new OpenFiles({
  bring: bringMedia,
  cancel: cancelMedia,
  toUrl: (blob) => URL.createObjectURL(blob),
  dropUrl: (url) => URL.revokeObjectURL(url),
});
const player = new Player(new Audio());

type Scene = {
  files: Files;
  connected: boolean;
  /** Whether the conversation is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** Newest first. */
  messages: () => readonly Message[];
  /** Opens a photo over the window. */
  open: (key: string) => void;
};
const SceneContext = createContext<Scene | null>(null);
const useScene = (): Scene => useContext(SceneContext)!;

/** The files of the open chat for the rows inside, and the photo opened from them. */
export function MediaScene({
  account,
  history,
  connected,
  shown,
  children,
}: {
  account: string;
  history: History;
  connected: boolean;
  shown: boolean;
  children: ReactNode;
}) {
  const files = openFiles.of(account, history);
  const [opened, open] = useState<string | null>(null);
  useEffect(() => (shown ? () => player.stop() : undefined), [files, shown]);
  const scene = useMemo(
    () => ({
      files,
      connected,
      shown,
      messages: () => history.snapshot().messages,
      open,
    }),
    [files, connected, shown, history],
  );
  return (
    <SceneContext value={scene}>
      {children}
      {opened !== null && <Viewer first={opened} onClose={() => open(null)} />}
    </SceneContext>
  );
}

/** Whether it is on screen, or less than one screen away. */
function useNear(box: RefObject<HTMLElement | null>): boolean {
  const { shown } = useScene();
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = box.current!;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)!.isIntersecting),
      { root: element.closest('.area'), rootMargin: '100% 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return near && shown;
}

function useFile(message: Message, show: Show, wanted: boolean): File | null {
  const { files } = useScene();
  useEffect(
    () => (wanted ? files.want(message, show) : undefined),
    [files, message, show, wanted],
  );
  return useSyncExternalStore(files.subscribe, () => files.get(message.key));
}

/** Why there is nothing to see or hear yet, and what the person can do about it. */
function Pending({
  file,
  onRetry,
}: {
  file: File | null;
  onRetry: (reupload: boolean) => void;
}) {
  const { connected } = useScene();
  if (file?.state !== 'failed')
    return connected ? (
      <span className="loading" role="status" aria-label="Carregando" />
    ) : (
      <span className="trouble">Aguardando a conexão da conta</span>
    );
  const { code, reason } = file;
  const own = code.startsWith('MEDIA_') || code === 'VIEW_ONCE';
  const expired = code === 'MEDIA_EXPIRED';
  const again = expired || code === 'MEDIA_LATE' || !own;
  return (
    <span className="trouble" role="status">
      {own ? reason : 'Não foi possível baixar.'}
      {again && (
        <button type="button" onClick={() => onRetry(expired)}>
          {expired ? 'Pedir ao celular' : 'Tentar de novo'}
        </button>
      )}
    </span>
  );
}

/** It came whole, but this system cannot draw or play it. */
const Unplayable = () => (
  <span className="trouble" role="status">
    Este formato não abre aqui. Veja no celular.
  </span>
);

/** The few pixels that came with the message, until the photo is here. */
function Thumbnail({ base64 }: { base64: string }) {
  const show = useCallback(
    (image: HTMLImageElement) => {
      let url = '';
      try {
        const bytes = Uint8Array.from(atob(base64), (byte) =>
          byte.charCodeAt(0),
        );
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
        image.src = url;
      } catch {
        // Said by the sender: anything can be there.
      }
      return () => URL.revokeObjectURL(url);
    },
    [base64],
  );
  return <img ref={show} className="thumbnail" alt="" />;
}

/** The image once it is here, or null; and what to show instead. */
function useImage(message: Message, wanted: boolean) {
  const { files } = useScene();
  const file = useFile(message, 'image', wanted);
  const [broken, setBroken] = useState<string | null>(null);
  // Not held while unwanted, so its address may stop working.
  const url = wanted && file?.state === 'ready' ? file.url : null;
  const failed = url !== null && url === broken;
  return {
    url: failed ? null : url,
    onError: () => setBroken(url),
    // Nothing turns out of sight: far rows would keep the processor busy.
    pending: !wanted ? null : failed ? (
      <Unplayable />
    ) : (
      <Pending
        file={file}
        onRetry={(reupload) => files.retry(message.key, reupload)}
      />
    ),
  };
}

function Photo({ message }: { message: Message }) {
  const { open } = useScene();
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  const { url, onError, pending } = useImage(message, near);
  const { thumbnail } = message.media!;
  // The place is taken before the photo comes, so nothing moves when it does.
  const style = { '--ratio': ratioOf(message.media!) } as CSSProperties;
  return (
    <div ref={box} className="photo" style={style}>
      {url ? (
        <button
          type="button"
          aria-label="Abrir a foto"
          onClick={() => open(message.key)}
        >
          <img src={url} alt="Foto" draggable={false} onError={onError} />
        </button>
      ) : (
        <>
          {thumbnail && <Thumbnail base64={thumbnail} />}
          {pending}
        </>
      )}
    </div>
  );
}

function Sticker({ message }: { message: Message }) {
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  const { url, onError, pending } = useImage(message, near);
  return (
    <div ref={box} className="sticker">
      {url ? (
        <img src={url} alt="Figurinha" draggable={false} onError={onError} />
      ) : (
        pending
      )}
    </div>
  );
}

const bars = 48;
/** The bars from one position to another, as one drawing. */
const draw = (levels: readonly number[], from: number, to: number): string =>
  levels
    .slice(from, to)
    .map((level, at) => {
      const half = 1 + level * 10;
      return `M${(from + at) * 4 + 2} ${12 - half}v${half * 2}`;
    })
    .join('');

function Sound({ message }: { message: Message }) {
  const { files, messages } = useScene();
  const { voice, seconds, waveform } = message.media!;
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  // A song can be large, so it waits for the click.
  const file = useFile(message, 'audio', near && voice);
  const { key } = message;
  const playing = useSyncExternalStore(player.subscribe, () => player.of(key));
  const broken = useSyncExternalStore(player.subscribe, () =>
    player.isBroken(key),
  );
  const levels = useMemo(() => levelsOf(waveform, bars), [waveform]);
  const next = (after: string) => voiceAfter(messages(), after);
  const toggle = () => player.toggle(files, message, next);
  const length = playing?.length ?? seconds ?? 0;
  const time = playing?.time ?? 0;
  const done = length ? Math.round((time / length) * bars) : 0;
  const failed = file?.state === 'failed';
  const loading = playing?.playing && file?.state === 'waiting';
  return (
    <div ref={box} className="audio">
      <button
        type="button"
        className="play"
        aria-label={playing?.playing ? 'Pausar' : 'Tocar'}
        disabled={failed || broken}
        onClick={toggle}
      >
        <Icon name={playing?.playing ? 'pause' : 'play'} />
      </button>
      {broken ? (
        <Unplayable />
      ) : failed ? (
        <Pending
          file={file}
          onRetry={(reupload) => {
            files.retry(key, reupload);
            // Nothing else wants a song. A voice message comes, and waits to be played.
            if (!voice) toggle();
          }}
        />
      ) : (
        <div className="track">
          <svg viewBox={`0 0 ${bars * 4} 24`} preserveAspectRatio="none">
            <path className="played" d={draw(levels, 0, done)} />
            <path d={draw(levels, done, bars)} />
          </svg>
          <input
            type="range"
            aria-label="Posição no áudio"
            aria-valuetext={duration(time)}
            min={0}
            max={length || 1}
            step="any"
            value={Math.min(time, length || 1)}
            disabled={!playing || loading}
            onChange={(event) => player.seek(event.target.valueAsNumber)}
          />
        </div>
      )}
      <span className="length">
        {loading
          ? 'Carregando…'
          : playing || length
            ? duration(playing ? time : length)
            : ''}
      </span>
      {playing ? (
        <button
          type="button"
          className="rate"
          aria-label={`Velocidade ${playing.rate}×`}
          onClick={() => player.faster()}
        >
          {String(playing.rate).replace('.', ',')}×
        </button>
      ) : (
        <Icon
          name={voice ? 'audio' : 'song'}
          label={voice ? 'Mensagem de voz' : 'Áudio'}
        />
      )}
    </div>
  );
}

/** What a message shows in place of words. Only for a message `inPlace` knows. */
export function Media({ message }: { message: Message }) {
  switch (inPlace(message)) {
    case 'photo':
      return <Photo message={message} />;
    case 'sticker':
      return <Sticker message={message} />;
    case 'audio':
      return <Sound message={message} />;
    default:
      return null;
  }
}

/** One photo over the window, and the others that are loaded in this chat. */
function Viewer({ first, onClose }: { first: string; onClose: () => void }) {
  const { messages } = useScene();
  const [key, setKey] = useState(first);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  const photos = messages().filter((message) => inPlace(message) === 'photo');
  const at = photos.findIndex((message) => message.key === key);
  const message = photos[at];
  // Newest first, so the one before is further on.
  const before = photos[at + 1]?.key;
  const after = photos[at - 1]?.key;
  // On the window: a click on a photo or a button can take the focus out of the dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const to =
        event.key === 'ArrowLeft'
          ? before
          : event.key === 'ArrowRight'
            ? after
            : undefined;
      if (to !== undefined) setKey(to);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [before, after]);
  return (
    <dialog
      ref={dialog}
      className="viewer"
      aria-label="Foto"
      onClose={onClose}
      onClick={(event) => {
        // Beside the photo, wherever that is.
        const target = event.target as Element;
        if (!target.closest('img, figcaption, button, .trouble'))
          dialog.current!.close();
      }}
    >
      <header>
        <time>
          {message?.timestamp &&
            `${new Date(message.timestamp * 1000).toLocaleDateString('pt-BR')} ${clock(message.timestamp)}`}
        </time>
        <button
          type="button"
          aria-label="Fechar"
          onClick={() => dialog.current!.close()}
        >
          <Icon name="close" />
        </button>
      </header>
      <button
        type="button"
        className="before"
        aria-label="Foto anterior"
        disabled={before === undefined}
        onClick={() => setKey(before!)}
      >
        <Icon name="back" />
      </button>
      {message ? (
        <Large key={key} message={message} />
      ) : (
        <p className="trouble">Esta foto não está mais na conversa.</p>
      )}
      <button
        type="button"
        className="after"
        aria-label="Próxima foto"
        disabled={after === undefined}
        onClick={() => setKey(after!)}
      >
        <Icon name="forward" />
      </button>
    </dialog>
  );
}

function Large({ message }: { message: Message }) {
  const { url, onError, pending } = useImage(message, true);
  return (
    <figure>
      {url ? <img src={url} alt="Foto" onError={onError} /> : pending}
      {message.text && (
        <figcaption dir="auto">{safeText(message.text)}</figcaption>
      )}
    </figure>
  );
}
