import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent, RefObject } from 'react';
import { bringMedia, cancelMedia } from '../bridge.ts';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { sentStickers } from '../stickers/files.ts';
import { OpenFiles, canRetry, isExpired, reasonOf } from './files.ts';
import type { Failed, File, Files, Show } from './files.ts';
import { Heard } from './heard.ts';
import { Player } from './player.ts';
import { Sights } from './sights.ts';
import type { Chat } from './sights.ts';

export const openFiles = new OpenFiles({
  bring: async (account, ticket, request, onArrived) =>
    sentStickers.of(request) ?? bringMedia(account, ticket, request, onArrived),
  cancel: cancelMedia,
  toUrl: (blob) => URL.createObjectURL(blob),
  dropUrl: (url) => URL.revokeObjectURL(url),
});
export const heard = new Heard();
export const player = new Player(new Audio(), heard.add);
export const sights = new Sights();

export type Scene = {
  account: string;
  files: Files;
  connected: boolean;
  /** Whether the conversation is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** Newest first. */
  messages: Chat['messages'];
  /** Opens a photo, a video or a document over the window. */
  open: (message: Message) => void;
  /** Goes to the settings of the transcription, for a key of Groq. */
  askKey: () => void;
  copy: (text: string) => void;
  /** Goes to a message of the chat. */
  go: (messageId: string) => void;
  title: Chat['title'];
  /** For an audio that plays: the same as long as the chat is open. Null where there is none. */
  chat: Chat | null;
  /** Whether this is a list apart from the conversation, which has photos and videos together. */
  apart: boolean;
  /** Of files that still wait to be sent: takes one of them out. */
  takeOut?: (message: Message) => void;
};
export const SceneContext = createContext<Scene | null>(null);
export const useScene = (): Scene => useContext(SceneContext)!;

/**
 * Closes the dialog a click was in. The focus goes back to where it was, and WebKit would
 * outline that place, which only helps who uses the keyboard: their clicks have no `detail`.
 */
export function closeOver(event: MouseEvent<HTMLElement>): void {
  event.currentTarget.closest('dialog')!.close();
  const { activeElement } = document;
  if (!event.detail || !(activeElement instanceof HTMLElement)) return;
  const quietly = { preventScroll: true, focusVisible: false };
  activeElement.blur();
  activeElement.focus(quietly);
}

/** Whether it is on screen, or less than one screen away. */
export function useNear(box: RefObject<HTMLElement | null>): boolean {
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

export function useFile(
  message: Message,
  show: Show,
  wanted: boolean,
): File | null {
  const { files } = useScene();
  useEffect(
    () => (wanted ? files.want(message, show) : undefined),
    [files, message, show, wanted],
  );
  return useSyncExternalStore(files.subscribe, () => files.get(message.key));
}

type Retry = (reupload: boolean) => void;

/** Why there is nothing to see or hear yet, and what the person can do about it. */
export function Pending({
  file,
  onRetry,
}: {
  file: File | null;
  onRetry: Retry;
}) {
  const { connected } = useScene();
  if (file?.state === 'failed')
    return <Failure failed={file} onRetry={onRetry} />;
  return connected ? (
    <span className="loading" role="status" aria-label="Carregando" />
  ) : (
    <span className="trouble">Aguardando a conexão da conta</span>
  );
}

/** How much of a file that can be large is here. */
export function Arriving({
  arrived,
  message,
  onCancel,
}: {
  arrived: number;
  message: Message;
  onCancel: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { connected } = useScene();
  // Said by the sender, so it can be wrong.
  const total = Math.max(message.media!.bytes ?? 0, arrived);
  return (
    <span className="arriving">
      {connected ? (
        <>
          <progress
            aria-label="Carregando"
            max={total || 1}
            // Without a value it only says that something is on its way.
            value={arrived || undefined}
          />
          <span className="size">
            {arrived ? `${size(arrived)} de ${size(total)}` : 'Carregando…'}
          </span>
        </>
      ) : (
        <span className="size">Aguardando a conexão da conta</span>
      )}
      <button
        type="button"
        className="only-icon"
        aria-label="Cancelar"
        onClick={onCancel}
      >
        <Icon name="close" />
      </button>
    </span>
  );
}

export function Failure({
  failed,
  onRetry,
}: {
  failed: Failed;
  onRetry: Retry;
}) {
  const expired = isExpired(failed);
  return (
    <span className="trouble" role="status">
      {reasonOf(failed)}
      {canRetry(failed) && (
        <button type="button" onClick={() => onRetry(expired)}>
          {expired ? 'Pedir ao celular' : 'Tentar de novo'}
        </button>
      )}
    </span>
  );
}

/** What is not seen here of a file that waits to be sent still leaves. */
export const goesWhole = 'Ao enviar, vai o arquivo inteiro.';

/** It is whole and of a known type, but this system could not draw or play it. */
export const Unplayable = () => (
  <span className="trouble" role="status">
    Não abriu aqui. {useScene().takeOut ? goesWhole : 'Veja no celular.'}
  </span>
);

/** The few pixels that came with the message, until the photo is here. */
export function Thumbnail({
  base64,
  onError,
}: {
  base64: string;
  onError?: () => void;
}) {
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
  return <img ref={show} className="thumbnail" alt="" onError={onError} />;
}
