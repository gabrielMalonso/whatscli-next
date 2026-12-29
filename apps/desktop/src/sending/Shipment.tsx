import { createContext, useContext, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { duration, levelsOf, ratioOf } from '../media/look.ts';
import { Bars, cardBars } from '../media/Track.tsx';
import type { Shipment, Shipping } from './shipping.ts';
import './sending.css';

export const ShippingContext = createContext<Shipping | null>(null);

function State({ item, shipping }: { item: Shipment; shipping: Shipping }) {
  const { key, step, left, file, refusal } = item;
  if (refusal !== null)
    return (
      <span className="trouble" role="alert">
        Não enviada: {refusal}
        <span className="choices">
          <button type="button" onClick={() => shipping.retry(key)}>
            Tentar de novo
          </button>
          <button type="button" onClick={() => shipping.discard(key)}>
            Descartar
          </button>
        </span>
      </span>
    );
  if (step === 'done') return null;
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
          aria-label="Cancelar"
          onClick={() => shipping.cancel(key)}
        >
          <Icon name="close" />
        </button>
      )}
    </span>
  );
}

/** A file on its way, in its place in the conversation. */
export function ShipmentBody({ message }: { message: Message }) {
  const shipping = useContext(ShippingContext)!;
  const item = useSyncExternalStore(shipping.subscribe, () =>
    shipping.find(message.key),
  );
  if (!item) return null;
  const { kind, picture, name, blob, voice, seconds } = item.file;
  const state = <State item={item} shipping={shipping} />;
  if (voice !== null)
    return (
      <>
        <div className="audio">
          <div className="track">
            <Bars levels={levelsOf(voice, cardBars)} />
          </div>
          <div className="controls">
            <span className="kind">
              <Icon name="audio" label="Mensagem de voz" />
            </span>
            <span className="length">{duration(seconds ?? 0)}</span>
          </div>
        </div>
        {state}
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
      <div className="over">{state}</div>
    </div>
  ) : (
    <div className="document">
      {kind === 'audio' ? (
        <Icon name="audio" label="Áudio" />
      ) : (
        <Icon name="file" label="Documento" />
      )}
      <span className="file" dir="auto">
        <span className="selectable">{name}</span>
      </span>
      <span className="size">{size(blob.size)}</span>
      <div className="actions">{state}</div>
    </div>
  );
}
