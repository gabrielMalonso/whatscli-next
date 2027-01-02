import {
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { size, whenLabel } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { PeopleContext, Text } from '../conversation/Text.tsx';
import { IconButton } from '../list/IconButton.tsx';
import { ownJid } from '../list/pictures.ts';
import { SaveFile } from '../media/Document.tsx';
import { useImage } from '../media/image.tsx';
import {
  duration,
  fileNameOf,
  inPlace,
  isPdf,
  sightOf,
} from '../media/look.ts';
import { Thumbnail, closeOver, useScene } from '../media/scene.tsx';
import { enlarge, isSecond } from './enlarge.ts';
import type { Zoom } from './enlarge.ts';
import { Film } from './Film.tsx';
import type { Reel } from './Film.tsx';
import { Frame } from './Frame.tsx';
import { goBack, smallAt, smallOf } from './grow.ts';
import { Others } from './Others.tsx';
import { Plain } from './Plain.tsx';
import { Book } from './Reading.tsx';

export { Reading } from './Reading.tsx';
export { Waiting } from './Waiting.tsx';

/** Who sent it. */
function From({ message }: { message: Message }) {
  const { account, title } = useScene();
  const people = useContext(PeopleContext)!;
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { fromMe, participant, jid } = message;
  const author = fromMe ? ownJid(account) : (participant ?? jid);
  const said = participant ? null : title();
  useEffect(() => {
    if (!fromMe) people.want([author]);
  }, [people, fromMe, author]);
  return <bdi>{fromMe ? 'Você' : people.name(author, said)}</bdi>;
}

const When = ({ timestamp }: Message) =>
  timestamp && <time>{whenLabel(timestamp * 1000, new Date())}</time>;

const Measures = ({ media }: Message) => (
  <span className="size">
    {[media!.seconds !== null && duration(media!.seconds), size(media!.bytes)]
      .filter(Boolean)
      .join(' · ')}
  </span>
);

/** Whether an arrow is of what is read: to its sides, or to select. */
const staysIn = ({ shiftKey }: KeyboardEvent): boolean => {
  const sheet = document.querySelector('.viewer :is(.pages, .desk, .cells)');
  return !!sheet && (shiftKey || sheet.scrollWidth > sheet.clientWidth);
};

/**
 * One photo or video over the app, and the others that are loaded in this chat, or in a list. Or
 * one of the files that wait to be sent, and then a PDF and a text are among them.
 */
export function Viewer({
  first,
  onClose,
}: {
  first: string;
  onClose: () => void;
}) {
  const { messages, go, apart, takeOut } = useScene();
  const [key, setKey] = useState(first);
  const [moved, setMoved] = useState<'older' | 'newer' | null>(null);
  /** A click on a video starts it, here or where it was opened from. The arrows do not. */
  const [clicked, setClicked] = useState(true);
  const [playing, setPlaying] = useState(false);
  const reelRef = useRef<Reel>(null);
  /** Whether Tab went to what has the keyboard. WebKit says so of a clicked button too, once a key is pressed. */
  const tabbedRef = useRef(false);
  const zoomRef = useRef<Zoom>(null);
  const percentRef = useRef<HTMLButtonElement>(null);
  // Newest first, so the one before is further on.
  const sights = takeOut ? messages() : messages().filter(sightOf);
  const at = sights.findIndex((message) => message.key === key);
  const message = sights[at];
  const sight = message && sightOf(message);
  const isVideo = sight === 'video';
  const pdf = sight === null && isPdf(message!.media!);
  const among = sights.length > 1;
  const goTo = (index: number, click = false) => {
    const next = sights[index];
    if (!message || !next || index === at) return;
    setKey(next.key);
    setMoved(index > at ? 'older' : 'newer');
    setClicked(click);
    setPlaying(false);
  };
  const pick = (index: number) => {
    if (index === at) reelRef.current?.play();
    // Now, so that a video has its player while the click lasts.
    else flushSync(() => goTo(index, true));
  };
  const turn = useEffectEvent((by: number) => goTo(at + by));
  // On the window: a click on a photo or a button can take the focus out of the dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') tabbedRef.current = true;
      if (event.key.startsWith('Arrow') && staysIn(event)) return;
      if (event.key === 'ArrowLeft') turn(1);
      else if (event.key === 'ArrowRight') turn(-1);
    };
    const onPointerDown = () => (tabbedRef.current = false);
    // WebKit would select the nearest words, those of the caption, in a drag from beside them. Those
    // of a notice can be selected too. Without an open photo or video this refuses nothing.
    document.onselectstart = () =>
      !document.querySelector(
        '.viewer:not(.reading, :has(:is(figcaption, .quotes):active)):active',
      );
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);
  // After `Frame`, which gives the keyboard to its X: there the space bar would close a video.
  useEffect(() => {
    if (isVideo && document.activeElement?.matches('body, .viewer .shuts'))
      document
        .querySelector<HTMLElement>('.viewer figure')
        ?.focus({ preventScroll: true });
  }, [key, isVideo]);
  // A file alone takes all of the width.
  const arrows = sight !== null || among;
  const caption = message?.text && (
    <figcaption>
      <Text text={message.text} mentions={message.mentions} />
    </figcaption>
  );
  return (
    <Frame
      name={
        takeOut && message
          ? fileNameOf(message.media!)
          : isVideo
            ? 'Vídeo'
            : 'Foto'
      }
      className={[
        sight === null && 'reading',
        pdf && 'pdf',
        takeOut && among && 'among',
      ]
        .filter(Boolean)
        .join(' ')}
      title={
        message && (
          <>
            {takeOut || inPlace(message) === 'document' ? (
              <span className="file" dir="auto">
                {fileNameOf(message.media!)}
              </span>
            ) : (
              <From message={message} />
            )}
            {takeOut ? <Measures {...message} /> : <When {...message} />}
          </>
        )
      }
      save={
        message &&
        (takeOut ? (
          <IconButton
            name={`Tirar ${fileNameOf(message.media!)}`}
            title="Tirar"
            icon="trash"
            onClick={(event) => {
              // The second click of two is not for the next one.
              if (event.detail > 1) return;
              if (among) goTo(at ? at - 1 : 1);
              else {
                goBack(event.currentTarget.closest('dialog')!, null);
                closeOver(event);
              }
              takeOut(message);
            }}
          />
        ) : (
          <SaveFile message={message} />
        ))
      }
      small={() =>
        takeOut
          ? // There the oldest is the first.
            smallAt(sights.length - 1 - at)
          : smallOf(key, apart)
      }
      rests={sight === 'photo' || (isVideo && playing)}
      {...(message && !takeOut && { onGo: () => go(message.id!) })}
      onClose={onClose}
    >
      {arrows && (
        <IconButton
          name="Anterior"
          icon="back"
          className="before only-icon"
          disabled={!message || at === sights.length - 1}
          onClick={() => goTo(at + 1)}
        />
      )}
      {message && isVideo ? (
        <Film
          key={key}
          message={message}
          start={clicked}
          moved={moved}
          playing={playing}
          onPlaying={setPlaying}
          reelRef={reelRef}
          tabbedRef={tabbedRef}
          caption={caption}
        />
      ) : pdf ? (
        <Book key={key} message={message!} />
      ) : message && !sight ? (
        <Plain key={key} message={message} />
      ) : message ? (
        <figure key={key} data-moved={moved}>
          <Large message={message} zoomRef={zoomRef} percentRef={percentRef} />
          {caption}
        </figure>
      ) : (
        <p className="trouble">Não está mais na conversa.</p>
      )}
      {arrows && (
        <IconButton
          name="Próxima"
          icon="forward"
          className="after only-icon"
          disabled={at <= 0}
          onClick={() => goTo(at - 1)}
        />
      )}
      {sight === 'photo' && (
        <div className="bar" role="group" aria-label="Zoom">
          <IconButton
            name="Diminuir"
            icon="minus"
            onClick={() => zoomRef.current?.by(1 / 1.25)}
          />
          {/* `enlarge.ts` writes it, so that nothing is drawn again while the photo moves. */}
          <button
            ref={percentRef}
            type="button"
            className="percent only-icon"
            title="Ajustar à tela"
            onClick={() => zoomRef.current?.by(0)}
          >
            100%
          </button>
          <IconButton
            name="Aumentar"
            icon="plus"
            onClick={() => zoomRef.current?.by(1.25)}
          />
        </div>
      )}
      {message && among && <Others sights={sights} at={at} onPick={pick} />}
    </Frame>
  );
}

/** The photo, and until it is drawn its few pixels, blurred, in the place that it will have. */
function Large({
  message,
  zoomRef,
  percentRef,
}: {
  message: Message;
  zoomRef: RefObject<Zoom | null>;
  percentRef: RefObject<HTMLButtonElement | null>;
}) {
  const { url, onError, pending } = useImage(message, true);
  const photo = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  /** The first of two clicks can come before the photo does. */
  const waits = useRef(false);
  /** One that was already here is there at once. */
  const [shows, setShows] = useState<'later' | 'now' | 'whole'>(
    url ? 'whole' : 'later',
  );
  useEffect(() => {
    if (!url) return;
    const enlarging = enlarge(photo.current!, percentRef.current!, waits);
    zoomRef.current = enlarging;
    return () => {
      zoomRef.current = null;
      enlarging.end();
    };
  }, [url, zoomRef, percentRef]);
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
        <div className="room" onClick={(event) => isSecond(waits, event)}>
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
        <img
          ref={photo}
          src={url}
          alt="Foto"
          data-shows={shows}
          onLoad={onLoad}
          onAnimationEnd={() => setShows('whole')}
          onError={onError}
        />
      )}
    </>
  );
}
