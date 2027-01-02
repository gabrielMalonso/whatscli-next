import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { Icon } from '../list/icons.tsx';
import { Card } from '../media/Card.tsx';
import { End, Line, Over } from '../media/Line.tsx';
import type { Going } from '../media/Line.tsx';
import { duration, levelsOf, ratioOf } from '../media/look.ts';
import { Ribbon } from '../media/Ribbon.tsx';
import { Speaker } from '../stickers/Speaker.tsx';
import { leaveRow } from './landing.ts';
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

/** How it goes, or null when it does not any more. */
function goingOf({ refusal, step, left, file }: Shipment): Going | null {
  if (refusal !== null || step === 'done') return null;
  if (step === 'queued') return { label: 'Na fila', said: 'Na fila', part: 0 };
  const total = file.blob.size;
  return step === 'whole'
    ? {
        label: 'Enviando ao WhatsApp',
        said: 'Enviando ao WhatsApp…',
        part: 1,
        waits: true,
      }
    : {
        label: 'Enviando',
        said: `${size(left)} de ${size(total)}`,
        part: left / total,
      };
}

/** A file on its way, in its place in the conversation. */
export function ShipmentBody({ message }: { message: Message }) {
  const shipping = useContext(ShippingContext)!;
  const item = useSyncExternalStore(shipping.subscribe, () =>
    shipping.find(message.key),
  );
  const spoken = item?.file.voice ?? null;
  const levels = useMemo(() => levelsOf(spoken), [spoken]);
  useLayoutEffect(() => leaveRow(message.key), [message.key]);
  if (!item) return null;
  const { kind, name, picture, voice, seconds } = item.file;
  const refused = item.refusal !== null && (
    <Refused item={item} shipping={shipping} />
  );
  const going = goingOf(item);
  // What is whole there can no longer be given up.
  const cancel =
    going && !going.waits ? () => shipping.cancel(item.key) : undefined;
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
  if (kind === 'audio')
    return (
      <>
        <div
          className="audio"
          title={[voice === null && name, going?.said]
            .filter(Boolean)
            .join('\n')}
        >
          <span className="kind">
            {voice === null ? (
              <Icon name="song" label="Áudio" />
            ) : (
              <Icon name="audio" label="Mensagem de voz" />
            )}
          </span>
          <div className="track">
            <Ribbon levels={levels} />
          </div>
          <span className="clock">
            <span className="length">{duration(seconds ?? 0)}</span>
          </span>
          {cancel && (
            <button
              type="button"
              className="only-icon"
              aria-label={voice === null ? `Cancelar ${name}` : 'Cancelar'}
              title="Cancelar"
              onClick={cancel}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        {refused}
        {going && <Line going={going} />}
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
      {refused && <div className="arriving">{refused}</div>}
      {going && <Over going={going} onCancel={cancel} />}
    </div>
  ) : (
    <Card media={message.media!} going={going}>
      {/* Empty, it keeps the place of the arrow, so the name does not move. */}
      <End
        going={going}
        {...(cancel && {
          button: {
            name: `Cancelar ${name}`,
            title: 'Cancelar',
            icon: 'close',
            act: cancel,
          },
        })}
      />
      {refused}
    </Card>
  );
}
