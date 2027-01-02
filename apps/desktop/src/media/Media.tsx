import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { History } from '../conversation/history.ts';
import type { Message } from '../conversation/message.ts';
import { recordings } from '../recording/all.ts';
import { soundKey, useSounding } from '../stickers/sounding.ts';
import { Speaker, speakerWords } from '../stickers/Speaker.tsx';
import { useViewer } from '../viewer/ready.ts';
import { Document } from './Document.tsx';
import { requestOf } from './files.ts';
import { followIn } from './following.ts';
import { useImage } from './image.tsx';
import { inPlace, ratioOf, sightOf } from './look.ts';
import {
  SceneContext,
  Thumbnail,
  openFiles,
  useNear,
  useScene,
} from './scene.tsx';
import type { Scene } from './scene.tsx';
import { Sound } from './Sound.tsx';
import { Transcript } from './Transcript.tsx';
import { Gif, Video } from './Video.tsx';
import './media.css';
import './audio.css';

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
  const chat = useMemo(
    () => ({
      messages: () => history.snapshot().messages,
      title: () => history.snapshot().chat?.name ?? null,
      follow: (key: string, onGone: () => void) =>
        followIn(history, key, onGone),
    }),
    [history],
  );
  const scene = useMemo(
    () => ({
      account,
      files,
      connected,
      shown,
      messages: chat.messages,
      open,
      askKey: onKey,
      copy: onCopy,
      go: history.go,
      title: chat.title,
      chat,
      apart: false,
    }),
    [account, files, connected, shown, history, chat, onCopy, onKey],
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
    chat: null,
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
  const viewer = useViewer();
  // It hides that the microphone is open.
  useEffect(() => {
    if (opened) recordings.pause();
  }, [opened]);
  if (!opened || !viewer) return null;
  return sightOf(opened) ? (
    <viewer.Viewer first={opened.key} onClose={onClose} />
  ) : (
    <viewer.Reading message={opened} onClose={onClose} />
  );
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

/**
 * For a picture that can move. WebKit keeps the memory of one that left the page while out of
 * sight. It does not when the last to go was in sight, so a copy is, of one pixel and for a
 * moment: docs/media.md, "The memory of a sticker that moves".
 */
function letGo(picture: HTMLImageElement) {
  return () => {
    const copy = new Image();
    copy.alt = '';
    copy.src = picture.src;
    copy.style.cssText =
      'position:fixed;inset:0 auto auto 0;width:1px;height:1px;z-index:-1;pointer-events:none';
    document.body.append(copy);
    setTimeout(() => copy.remove(), 200);
  };
}

function Sticker({ message }: { message: Message }) {
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  const { url, onError, pending } = useImage(message, near);
  return (
    <div ref={box} className="sticker">
      {!url ? (
        pending
      ) : message.media!.sound ? (
        <Sounding message={message} url={url} onError={onError} box={box} />
      ) : (
        <img
          ref={letGo}
          src={url}
          alt="Figurinha"
          draggable={false}
          onError={onError}
        />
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
        <img
          ref={letGo}
          src={sound.url!}
          alt=""
          draggable={false}
          onError={onError}
        />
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
      return message.media!.animated ? (
        <Gif message={message} />
      ) : (
        <Video message={message} />
      );
    case 'document':
      return <Document message={message} />;
    default:
      return null;
  }
}
