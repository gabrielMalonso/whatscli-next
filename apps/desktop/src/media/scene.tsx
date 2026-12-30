import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent, RefObject } from 'react';
import { bringMedia, cancelMedia, chooseDownloads } from '../bridge.ts';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { sentStickers } from '../stickers/files.ts';
import { OpenFiles } from './files.ts';
import type { Failed, File, Files, Show } from './files.ts';
import { Heard } from './heard.ts';
import { Player } from './player.ts';

export const openFiles = new OpenFiles({
  bring: async (account, ticket, request, onArrived) =>
    sentStickers.of(request) ?? bringMedia(account, ticket, request, onArrived),
  cancel: cancelMedia,
  toUrl: (blob) => URL.createObjectURL(blob),
  dropUrl: (url) => URL.revokeObjectURL(url),
});
export const heard = new Heard();
export const player = new Player(new Audio(), heard.add);

export type Scene = {
  account: string;
  files: Files;
  connected: boolean;
  /** Whether the conversation is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** Newest first. */
  messages: () => readonly Message[];
  /** Opens a photo or a document over the window. */
  open: (message: Message) => void;
  /** Goes to the settings of the transcription, for a key of Groq. */
  askKey: () => void;
  copy: (text: string) => void;
  /** Goes to a message of the chat. */
  go: (messageId: string) => void;
  /** What the chat calls itself, if it does. */
  title: () => string | null;
  /** Whether this is a list apart from the conversation, which has photos and videos together. */
  apart: boolean;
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
  onCancel: () => void;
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

const lasting = ['MEDIA_GONE', 'MEDIA_TYPE', 'VIEW_ONCE'];
/** Whether asking again can still bring the file. */
export const canRetry = ({ code }: Failed): boolean => !lasting.includes(code);

export function Failure({
  failed,
  onRetry,
}: {
  failed: Failed;
  onRetry: Retry;
}) {
  const { code, reason } = failed;
  const own = /^(MEDIA|SAVE|VIEW)_/.test(code);
  const expired = code === 'MEDIA_EXPIRED';
  const noFolder = code === 'SAVE_FOLDER';
  const choose = async () => {
    // One that could not be kept leaves this as it is.
    if (await chooseDownloads().catch(() => null)) onRetry(false);
  };
  return (
    <span className="trouble" role="status">
      {own ? reason : 'Não foi possível baixar.'}
      {canRetry(failed) && (
        <button
          type="button"
          onClick={() => (noFolder ? void choose() : onRetry(expired))}
        >
          {noFolder
            ? 'Mudar pasta'
            : expired
              ? 'Pedir ao celular'
              : 'Tentar de novo'}
        </button>
      )}
    </span>
  );
}

/** It came whole and of a known type, but this system could not draw or play it. */
export const Unplayable = () => (
  <span className="trouble" role="status">
    Não abriu aqui. Veja no celular.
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
