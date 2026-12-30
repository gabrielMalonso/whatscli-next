import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Card, End } from '../media/Card.tsx';
import { duration, levelsOf, ratioOf } from '../media/look.ts';
import { Ribbon } from '../media/Ribbon.tsx';
import { Speaker } from '../stickers/Speaker.tsx';
import type { Shipment, Shipping } from './shipping.ts';
import './sending.css';

export const ShippingContext = createContext<Shipping | null>(null);

type Of = { item: Shipment; shipping: Shipping };

/** Why it did not leave, and what the person can do about it. */
const Refused = ({ item: { key, refusal, again }, shipping }: Of) => (
  <span className="trouble" role="alert">
    Não enviada: {refusal}
    <span className="choices">
      {again.includes('same') && (
        <button type="button" onClick={() => shipping.retry(key)}>
          Tentar de novo
        </button>
      )}
      {again.includes('without-sound') && (
        <button
          type="button"
          onClick={() => shipping.retry(key, 'without-sound')}
        >
          Enviar sem som
        </button>
      )}
      <button type="button" onClick={() => shipping.discard(key)}>
        Descartar
      </button>
    </span>
  </span>
);

/** Over a photo or a video, and under a voice message. */
function Leaving({ item, shipping }: Of) {
  const { key, step, left, file } = item;
  const total = file.blob.size;
  return (
    <span className="arriving">
      <progress
        aria-label="Enviando"
        max={total}
        // Without a value it only says that something is on its way.
        value={step === 'whole' ? undefined : left}
      />
      <span className="size">
        {step === 'queued'
          ? 'Na fila'
          : step === 'whole'
            ? 'Enviando ao WhatsApp…'
            : `${size(left)} de ${size(total)}`}
      </span>
      {step !== 'whole' && (
        <button
          type="button"
          className="only-icon"
          aria-label="Cancelar"
          onClick={() => shipping.cancel(key)}
        >
          <Icon name="close" />
        </button>
      )}
    </span>
  );
}

/** At the end of the card of any other file. */
function Ring({ item: { key, step, left, file }, shipping }: Of) {
  if (step === 'whole')
    return <End going={{ label: 'Enviando ao WhatsApp', part: null }} />;
  const queued = step === 'queued';
  return (
    <End
      going={{
        label: queued ? 'Na fila' : 'Enviando',
        part: queued ? 0 : left / file.blob.size,
      }}
      button={{
        name: `Cancelar ${file.name}`,
        title: queued ? 'Na fila. Cancelar' : 'Cancelar',
        icon: 'close',
        act: () => shipping.cancel(key),
      }}
    />
  );
}

/** A file on its way, in its place in the conversation. */
export function ShipmentBody({ message }: { message: Message }) {
  const shipping = useContext(ShippingContext)!;
  const item = useSyncExternalStore(shipping.subscribe, () =>
    shipping.find(message.key),
  );
  const spoken = item?.file.voice ?? null;
  const levels = useMemo(() => levelsOf(spoken), [spoken]);
  if (!item) return null;
  const { kind, picture, voice, seconds } = item.file;
  const { step, refusal } = item;
  const refused = refusal !== null && (
    <Refused item={item} shipping={shipping} />
  );
  const going = refusal === null && step !== 'done';
  if (kind === 'sticker')
    return (
      <>
        {/* Its hour says that it is on its way. */}
        <div className="sticker">
          <img src={picture!.url} alt="Figurinha" draggable={false} />
          {message.media?.sound && <Speaker />}
        </div>
        {refused}
      </>
    );
  if (voice !== null)
    return (
      <>
        <div className="audio">
          <span className="kind">
            <Icon name="audio" label="Mensagem de voz" />
          </span>
          <div className="track">
            <Ribbon levels={levels} />
          </div>
          <span className="clock">
            <span className="length">{duration(seconds ?? 0)}</span>
          </span>
        </div>
        {refused}
        {going && <Leaving item={item} shipping={shipping} />}
      </>
    );
  return picture ? (
    <div
      className="photo"
      style={{ '--ratio': ratioOf(picture) } as CSSProperties}
    >
      <img
        src={picture.url}
        alt={kind === 'video' ? 'Vídeo' : 'Foto'}
        draggable={false}
      />
      <div className="over">
        {refused}
        {going && <Leaving item={item} shipping={shipping} />}
      </div>
    </div>
  ) : (
    <Card media={message.media!}>
      {/* Empty, it keeps the place of the arrow, so the name does not move. */}
      {going ? <Ring item={item} shipping={shipping} /> : <End />}
      {refused}
    </Card>
  );
}
