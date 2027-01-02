import { Icon } from '../list/icons.tsx';
import { clock } from './message.ts';
import type { ChatCall } from './message.ts';
import './call.css';

const kinds = new Map([
  [true, 'Ligação de vídeo'],
  [false, 'Ligação de voz'],
]);
const ends: Record<ChatCall['end'], string> = {
  offered: 'Chamando…',
  answered: 'Em andamento',
  'not-answered': 'Não atendida',
  'answered-elsewhere': 'Atendida em outro aparelho',
  'declined-elsewhere': 'Recusada em outro aparelho',
  declined: 'Recusada',
  completed: 'Terminada',
  unknown: 'Sem informação',
};
/** Its side says the same, to who sees it. */
const ways = { made: 'Feita', received: 'Recebida', unknown: '' };

/** A call, on the side of who made it. In the middle when nobody knows who did. */
export function CallLine({
  call: { outgoing, video, end, at },
  caller,
}: {
  call: ChatCall;
  caller: string | null;
}) {
  const way = outgoing === null ? 'unknown' : outgoing ? 'made' : 'received';
  const missed = way === 'received' && end === 'not-answered';
  return (
    <p className={`call ${way}`}>
      <Icon
        name={video ? 'video' : 'phone'}
        label={ways[way]}
        tone={missed ? 'bad' : ''}
      />
      <span>
        {kinds.get(video!) ?? 'Ligação'}
        {caller !== null && (
          <>
            {' de '}
            <bdi>{caller}</bdi>
          </>
        )}
        {` · ${ends[end]}`}
      </span>
      <time>{clock(at)}</time>
    </p>
  );
}
