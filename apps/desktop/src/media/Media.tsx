import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { History } from '../conversation/history.ts';
import { clock } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Text } from '../conversation/Text.tsx';
import { Icon } from '../list/icons.tsx';
import { Document, DocumentViewer } from './Document.tsx';
import { duration, inPlace, levelsOf, ratioOf, voiceAfter } from './look.ts';
import {
  Pending,
  SceneContext,
  Thumbnail,
  Unplayable,
  closeOver,
  openFiles,
  player,
  useFile,
  useNear,
  useScene,
} from './scene.tsx';
import { ToWords, Transcript } from './Transcript.tsx';
import type { Scene } from './scene.tsx';
import { Video } from './Video.tsx';
import './media.css';

/** The files of the open chat for the rows inside, and what is opened from them. */
export function MediaScene({
  account,
  history,
  connected,
  shown,
  onCopy,
  onKey,
  children,
}: {
  account: string;
  history: History;
  connected: boolean;
  shown: boolean;
  /** This and the next one are always the same functions. */
  onCopy: (text: string) => void;
  onKey: Scene['askKey'];
  children: ReactNode;
}) {
  const files = openFiles.of(account, history);
  const [opened, open] = useState<Message | null>(null);
  useEffect(() => (shown ? () => player.stop() : undefined), [files, shown]);
  const scene = useMemo(
    () => ({
      account,
      files,
      connected,
      shown,
      messages: () => history.snapshot().messages,
      open,
      askKey: onKey,
      copy: onCopy,
    }),
    [account, files, connected, shown, history, onCopy, onKey],
  );
  return (
    <SceneContext value={scene}>
      {children}
      <Over opened={opened} onClose={() => open(null)} />
    </SceneContext>
  );
}

const nothing = () => {};

/** The same, for a list of what was sent in the chat. */
export function SharedScene({
  account,
  history,
  connected,
  shown,
  messages,
  onGo,
  children,
}: {
  account: string;
  history: History;
  connected: boolean;
  shown: boolean;
  messages: readonly Message[];
  onGo: (messageId: string) => void;
  children: ReactNode;
}) {
  const [opened, open] = useState<Message | null>(null);
  const scene = {
    account,
    files: openFiles.of(account, history),
    connected,
    shown,
    messages: () => messages,
    open,
    askKey: nothing,
    copy: nothing,
    go: onGo,
  };
  return (
    <SceneContext value={scene}>
      {children}
      {opened &&
        // Beside the other one, and with its looks.
        createPortal(
          <Over opened={opened} onClose={() => open(null)} />,
          document.querySelector('.conversation')!,
        )}
    </SceneContext>
  );
}

function Over({
  opened,
  onClose,
}: {
  opened: Message | null;
  onClose: () => void;
}) {
  if (!opened) return null;
  return inPlace(opened) === 'document' ? (
    <DocumentViewer message={opened} onClose={onClose} />
  ) : (
    <Viewer first={opened.key} onClose={onClose} />
  );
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
          onClick={() => open(message)}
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
  const fixed = !playing || loading;
  // The slider stops half its thumb before each end, so a click on it would miss.
  const seek = (event: PointerEvent<HTMLElement>) => {
    if (fixed || !(event.buttons & 1)) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const part = (event.clientX - left) / width;
    player.seek(Math.min(1, Math.max(0, part)) * length);
  };
  return (
    <div ref={box} className="audio">
      <button
        type="button"
        className="play"
        aria-label={playing?.playing ? 'Pausar' : 'Tocar'}
        disabled={failed || broken}
        onClick={(event) => {
          // On a Mac a click does not, and the space bar would scroll the messages.
          event.currentTarget.focus({ preventScroll: true });
          toggle();
        }}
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
        <div
          className="track"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            seek(event);
          }}
          onPointerMove={seek}
        >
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
            disabled={fixed}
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
        {voice &&
          (playing ? (
            <button
              type="button"
              className="rate"
              aria-label={`Velocidade ${playing.rate}×`}
              onClick={() => player.faster()}
            >
              {String(playing.rate).replace('.', ',')}×
            </button>
          ) : (
            <Icon name="audio" label="Mensagem de voz" />
          ))}
      </span>
      {voice ? (
        <ToWords message={message} audio={file} />
      ) : (
        <Icon name="song" label="Áudio" />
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
      return (
        <>
          <Sound message={message} />
          {message.media!.voice && <Transcript message={message} />}
        </>
      );
    case 'video':
      return <Video message={message} />;
    case 'document':
      return <Document message={message} />;
    default:
      return null;
  }
}

/** One photo over the window, and the others that are loaded in this chat; in a list, also its videos. */
function Viewer({ first, onClose }: { first: string; onClose: () => void }) {
  const { messages, go } = useScene();
  const [key, setKey] = useState(first);
  /** The click that opened it starts a video, and only that one. */
  const [moved, setMoved] = useState(false);
  const goTo = (key: string) => {
    setKey(key);
    setMoved(true);
  };
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    // Not on what leaves for the conversation, which comes first.
    close.current!.focus();
  }, []);
  const photos = messages().filter((message) => {
    const shows = inPlace(message);
    return shows === 'photo' || (go && shows === 'video');
  });
  const at = photos.findIndex((message) => message.key === key);
  const message = photos[at];
  const name = message && inPlace(message) === 'video' ? 'Vídeo' : 'Foto';
  // Newest first, so the one before is further on.
  const before = photos[at + 1]?.key;
  const after = photos[at - 1]?.key;
  // On the window: a click on a photo or a button can take the focus out of the dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // They are of its controls there.
      if (event.target instanceof HTMLVideoElement) return;
      const to =
        event.key === 'ArrowLeft'
          ? before
          : event.key === 'ArrowRight'
            ? after
            : undefined;
      if (to !== undefined) {
        setKey(to);
        setMoved(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [before, after]);
  return (
    <dialog
      ref={dialog}
      className="viewer"
      aria-label={name}
      onClose={onClose}
      onClick={(event) => {
        // Beside the photo, wherever that is.
        const target = event.target as Element;
        if (!target.closest('img, .photo, figcaption, button, .trouble'))
          closeOver(event);
      }}
    >
      <header>
        <time>
          {message?.timestamp &&
            `${new Date(message.timestamp * 1000).toLocaleDateString('pt-BR')} ${clock(message.timestamp)}`}
        </time>
        {go && message && (
          <button
            type="button"
            onClick={(event) => {
              closeOver(event);
              go(message.id!);
            }}
          >
            Ver na conversa
          </button>
        )}
        <button
          ref={close}
          type="button"
          aria-label="Fechar"
          onClick={closeOver}
        >
          <Icon name="close" />
        </button>
      </header>
      <button
        type="button"
        className="before"
        aria-label={go ? 'Anterior' : 'Foto anterior'}
        disabled={before === undefined}
        onClick={() => goTo(before!)}
      >
        <Icon name="back" />
      </button>
      {message ? (
        <figure key={key}>
          {name === 'Vídeo' ? (
            <Video message={message} start={!moved} />
          ) : (
            <Large message={message} />
          )}
          {message.text && (
            <figcaption>
              <Text text={message.text} mentions={message.mentions} />
            </figcaption>
          )}
        </figure>
      ) : (
        <p className="trouble">Não está mais na conversa.</p>
      )}
      <button
        type="button"
        className="after"
        aria-label={go ? 'Próxima' : 'Próxima foto'}
        disabled={after === undefined}
        onClick={() => goTo(after!)}
      >
        <Icon name="forward" />
      </button>
    </dialog>
  );
}

function Large({ message }: { message: Message }) {
  const { url, onError, pending } = useImage(message, true);
  return url ? <img src={url} alt="Foto" onError={onError} /> : pending;
}
