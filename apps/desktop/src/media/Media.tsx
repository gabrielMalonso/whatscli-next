import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { History } from '../conversation/history.ts';
import { whenLabel } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { PeopleContext, Text } from '../conversation/Text.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { ownJid } from '../list/pictures.ts';
import { recordings } from '../recording/all.ts';
import { soundKey, useSounding } from '../stickers/sounding.ts';
import { Speaker, speakerWords } from '../stickers/Speaker.tsx';
import { Document, DocumentViewer, SaveFile } from './Document.tsx';
import { enlarge } from './enlarge.ts';
import { requestOf } from './files.ts';
import { goBack, growFrom } from './grow.ts';
import { inPlace, ratioOf } from './look.ts';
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
import type { Scene } from './scene.tsx';
import { Sound } from './Sound.tsx';
import { Transcript } from './Transcript.tsx';
import { Video } from './Video.tsx';
import './media.css';
import './audio.css';
import './grow.css';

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
      go: history.go,
      title: () => history.snapshot().chat?.name ?? null,
      apart: false,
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
    title: () => history.snapshot().chat?.name ?? null,
    apart: true,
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
  // It hides that the microphone is open.
  useEffect(() => {
    if (opened) recordings.pause();
  }, [opened]);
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
    <div ref={box} className="photo" style={style} data-photo={message.key}>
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
  if (message.media!.sound)
    return (
      <div ref={box} className="sticker">
        {url ? (
          <Sounding message={message} url={url} onError={onError} box={box} />
        ) : (
          pending
        )}
      </div>
    );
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

/** One that has a sound: a click on it plays both from their beginning, and another one stops. */
function Sounding({
  message,
  url,
  onError,
  box,
}: {
  message: Message;
  url: string;
  onError: () => void;
  box: RefObject<HTMLElement | null>;
}) {
  const { files } = useScene();
  const { key } = message;
  const want = useCallback(
    () =>
      files.wantAs(soundKey(key), {
        ...requestOf(message),
        show: 'audio',
        sound: true,
      }),
    [files, key, message],
  );
  // It comes with the picture, as a voice message does, so a click finds it here.
  useEffect(want, [want]);
  const sound = useSounding(key, files, want, url, box);
  const says = speakerWords(sound.state, sound.trouble, 'da figurinha');
  return (
    <>
      <button
        type="button"
        aria-label={says}
        title={says}
        onClick={sound.toggle}
      >
        <img src={sound.url!} alt="" draggable={false} onError={onError} />
      </button>
      <Speaker state={sound.state} trouble={sound.trouble} />
    </>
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

/** Who sent it, and when. */
function From({ message }: { message: Message }) {
  const { account, title } = useScene();
  const people = useContext(PeopleContext)!;
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { fromMe, participant, jid, timestamp } = message;
  const author = fromMe ? ownJid(account) : (participant ?? jid);
  const said = participant ? null : title();
  useEffect(() => {
    if (!fromMe) people.want([author]);
  }, [people, fromMe, author]);
  return (
    <div className="from">
      <Avatar
        account={account}
        jid={author}
        name={fromMe ? null : people.known(author, said)}
      />
      <bdi>{fromMe ? 'Você' : people.name(author, said)}</bdi>
      {timestamp && <time>{whenLabel(timestamp * 1000, new Date())}</time>}
    </div>
  );
}

/** One photo over the window, and the others that are loaded in this chat; in a list, also its videos. */
function Viewer({ first, onClose }: { first: string; onClose: () => void }) {
  const { messages, go, apart } = useScene();
  const [key, setKey] = useState(first);
  /** The click that opened it starts a video, and only that one. */
  const [moved, setMoved] = useState<'older' | 'newer' | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    // Not on what leaves for the conversation, which comes first.
    close.current!.focus();
    growFrom(dialog.current!, first, apart);
  }, [first, apart]);
  const photos = messages().filter((message) => {
    const shows = inPlace(message);
    return shows === 'photo' || (apart && shows === 'video');
  });
  const at = photos.findIndex((message) => message.key === key);
  const message = photos[at];
  const name = message && inPlace(message) === 'video' ? 'Vídeo' : 'Foto';
  // Newest first, so the one before is further on.
  const before = photos[at + 1]?.key;
  const after = photos[at - 1]?.key;
  const goTo = (to: 'older' | 'newer') => {
    const next = to === 'older' ? before : after;
    if (next === undefined) return;
    setKey(next);
    setMoved(to);
  };
  const turn = useEffectEvent(goTo);
  const leave = () => goBack(dialog.current!, key, apart);
  // On the window: a click on a photo or a button can take the focus out of the dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // They are of its controls there.
      if (event.target instanceof HTMLVideoElement) return;
      if (event.key === 'ArrowLeft') turn('older');
      else if (event.key === 'ArrowRight') turn('newer');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return (
    <dialog
      ref={dialog}
      className="viewer"
      aria-label={name}
      // Esc. The buttons and a click beside the photo say it themselves.
      onCancel={leave}
      onClose={onClose}
      onClick={(event) => {
        // Beside the photo, wherever that is.
        const target = event.target as Element;
        const taken =
          'img, .photo, .frame, .from, figcaption, button, .trouble';
        if (!target.closest(taken)) {
          leave();
          closeOver(event);
        }
      }}
    >
      <header>
        {message && (
          <>
            <From message={message} />
            <button
              type="button"
              className="only-icon"
              aria-label="Ver na conversa"
              title="Ver na conversa"
              onClick={(event) => {
                // The conversation moves to the message, so there is nowhere to go back to.
                goBack(dialog.current!, undefined, apart);
                closeOver(event);
                go(message.id!);
              }}
            >
              <Icon name="chat" />
            </button>
            <SaveFile message={message} />
          </>
        )}
        <button
          ref={close}
          type="button"
          className="only-icon"
          aria-label="Fechar"
          title="Fechar"
          onClick={(event) => {
            leave();
            closeOver(event);
          }}
        >
          <Icon name="close" />
        </button>
      </header>
      <button
        type="button"
        className="before only-icon"
        aria-label={apart ? 'Anterior' : 'Foto anterior'}
        disabled={before === undefined}
        onClick={() => goTo('older')}
      >
        <Icon name="back" />
      </button>
      {message ? (
        <figure key={key} data-moved={moved}>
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
        className="after only-icon"
        aria-label={apart ? 'Próxima' : 'Próxima foto'}
        disabled={after === undefined}
        onClick={() => goTo('newer')}
      >
        <Icon name="forward" />
      </button>
    </dialog>
  );
}

/** The photo, and until it is drawn its few pixels, blurred, in the place that it will have. */
function Large({ message }: { message: Message }) {
  const { url, onError, pending } = useImage(message, true);
  const photo = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  /** One that was already here is there at once. */
  const [shows, setShows] = useState<'later' | 'now' | 'whole'>(
    url ? 'whole' : 'later',
  );
  useEffect(() => (url ? enlarge(photo.current!) : undefined), [url]);
  const { thumbnail, width, height } = message.media!;
  const size =
    width && height
      ? ({ '--wide': `${width}px`, '--ratio': width / height } as CSSProperties)
      : undefined;
  const onLoad = () => {
    // Its place is where the preview ends, which can still be growing.
    const moves = frame.current?.getAnimations() ?? [];
    void Promise.allSettled(moves.map(({ finished }) => finished)).then(() =>
      setShows((before) => (before === 'later' ? 'now' : before)),
    );
  };
  return (
    <>
      {(!url || shows !== 'whole') && (
        <div className="room">
          <div
            ref={frame}
            className={size ? 'frame sized' : 'frame'}
            style={size}
          >
            {thumbnail && (
              <>
                <Thumbnail base64={thumbnail} />
                <Thumbnail base64={thumbnail} />
              </>
            )}
          </div>
          {!url && pending}
        </div>
      )}
      {url && (
        <>
          <img
            ref={photo}
            src={url}
            alt="Foto"
            data-shows={shows}
            onLoad={onLoad}
            onAnimationEnd={() => setShows('whole')}
            onError={onError}
          />
          <span className="percent" aria-hidden />
        </>
      )}
    </>
  );
}
