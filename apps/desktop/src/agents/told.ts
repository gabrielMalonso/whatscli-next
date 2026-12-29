import { record as fields } from '../json.ts';
import type { IconName } from '../list/icons.tsx';
import { mentionsOf, text as string } from '../list/rows.ts';
import { oneLine } from '../list/text.ts';
import type { Act } from './journal.ts';

/** How far it went. The last three are not confirmed: `uncertain` can still be on its way. */
type Proof =
  | 'read'
  | 'delivered'
  | 'accepted'
  | 'waiting'
  | 'uncertain'
  | 'error'
  | 'kept';

/** What the runtime tells of one act: the journal says only who did it, to whom and when. */
export type Told = {
  text: string;
  mentions: readonly string[];
  /** Of what a message carries besides text. */
  icon: IconName | null;
  /** Whether it was done or undone, such as archived or back in the list. */
  value: boolean | null;
  emoji: string | null;
  /** Where WhatsApp has the message, when it is not the address that was named. */
  jid: string | null;
  proof: Proof;
  /** Whether the conversation has it. One that never came back from the send is in none. */
  stored: boolean;
};

const messages = new Set([
  'send',
  'send-file',
  'send-media',
  'send-contact',
  'forward',
]);
export const isMessage = ({ kind }: Act): boolean => messages.has(kind);

const media: Record<string, [IconName, string]> = {
  image: ['image', 'Foto'],
  video: ['video', 'Vídeo'],
  audio: ['audio', 'Áudio'],
  document: ['file', 'Documento'],
  sticker: ['image', 'Figurinha'],
};

function proofOf(request: Record<string, unknown>): Proof {
  if (request.read === 'read') return 'read';
  if (request.delivery === 'delivered') return 'delivered';
  const queue = string(fields(request.queue)?.status);
  if (
    request.acceptance === 'server-ack' ||
    fields(request.appStateResponse)?.status === 'version-matched' ||
    // WhatsApp showed it already, or something newer took its place.
    queue === 'observed' ||
    queue === 'superseded'
  )
    return 'accepted';
  if (request.notSent !== undefined) return 'kept';
  // The runtime still tries it.
  if (queue === 'queued') return 'waiting';
  if (request.errorObserved === true) return 'error';
  return request.attempt === 'uncertain' ? 'uncertain' : 'waiting';
}

/** Null when the runtime does not know it. */
export function readTold(answer: unknown): Told | null {
  const request = fields(answer);
  const operation = fields(request?.operation);
  if (!request || !operation) return null;
  const { kind, value, remove } = operation;
  const route = fields(request.route);
  const [carried, label] = media[string(operation.media) ?? ''] ?? [];
  const file = (string(operation.fileName) ?? string(operation.path) ?? '')
    .split('/')
    .at(-1)!;
  const said =
    string(operation.text) ||
    string(operation.caption) ||
    string(operation.name) ||
    oneLine(file) ||
    label ||
    '';
  return {
    text: said,
    mentions: mentionsOf({ ...operation, text: said }),
    icon:
      kind === 'forward'
        ? 'share'
        : kind === 'send-contact'
          ? 'person'
          : (carried ?? (kind === 'send-file' ? 'file' : null)),
    value: typeof value === 'boolean' ? value : remove === true ? false : null,
    emoji: string(operation.emoji),
    jid: route?.status === 'proven' ? string(route.jid) : null,
    proof: proofOf(request),
    stored:
      request.attempt === 'sdk-returned' || request.acceptance === 'server-ack',
  };
}

/** How long a send can be on its way, and a file, before nobody knows what became of it. */
const graceMs = 60_000;
const fileGraceMs = 10 * 60_000;
/** When an act that nothing answered yet stops being only late. */
export const lateAt = ({ at, kind }: Act): number =>
  at + (kind === 'send' || kind === 'send-contact' ? graceMs : fileGraceMs);

/** Whether nobody knows that it happened, or it is known that it did not. Never one that is only late. */
export const inDoubt = (act: Act, { proof }: Told, now: number): boolean =>
  proof === 'error' ||
  proof === 'kept' ||
  (proof === 'uncertain' && now >= lateAt(act));

const marks: Record<
  string,
  Record<'done' | 'undone' | 'either', [IconName, string]>
> = {
  archive: {
    done: ['archive', 'Arquivou'],
    undone: ['unarchive', 'Desarquivou'],
    either: ['archive', 'Arquivou ou desarquivou'],
  },
  'mark-read': {
    done: ['read', 'Marcou como lida'],
    undone: ['unread', 'Marcou como não lida'],
    either: ['read', 'Marcou como lida ou não lida'],
  },
  react: {
    done: ['smile', 'Reagiu'],
    undone: ['smile', 'Tirou a reação'],
    either: ['smile', 'Reagiu'],
  },
  pin: {
    done: ['pin', 'Fixou a conversa'],
    undone: ['unpin', 'Desafixou a conversa'],
    either: ['pin', 'Fixou ou desafixou a conversa'],
  },
  'pin-message': {
    done: ['pin', 'Fixou uma mensagem'],
    undone: ['unpin', 'Desafixou uma mensagem'],
    either: ['pin', 'Fixou ou desafixou uma mensagem'],
  },
  star: {
    done: ['star', 'Favoritou uma mensagem'],
    undone: ['unstar', 'Tirou uma mensagem das favoritas'],
    either: ['star', 'Favoritou ou desfavoritou uma mensagem'],
  },
  'favorite-sticker': {
    done: ['heart', 'Adicionou uma figurinha às favoritas'],
    undone: ['unheart', 'Tirou uma figurinha das favoritas'],
    either: ['heart', 'Mudou as figurinhas favoritas'],
  },
};
const single: Record<string, [IconName, string]> = {
  edit: ['pencil', 'Editou uma mensagem'],
  delete: ['trash', 'Apagou uma mensagem para todos'],
  'delete-for-me': ['trash', 'Apagou uma mensagem só nesta conta'],
};

/** The icon and the name of an act that is no message. Until it was read, it can be either. */
export const markOf = (
  kind: string,
  value: boolean | null = null,
): [IconName, string] =>
  marks[kind]?.[value === null ? 'either' : value ? 'done' : 'undone'] ??
  single[kind] ?? ['agent', 'Outra ação'];
