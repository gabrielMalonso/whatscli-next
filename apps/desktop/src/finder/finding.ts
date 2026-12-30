import type { MenuItem } from '../actions/Menu.tsx';
import type { Item } from '../list/items.ts';
import { searchMinimum } from '../list/model.ts';
import { formatPhone, graphemes, plainSearch } from '../list/text.ts';
import type { Dial } from './dialing.ts';

/** What has a limit, and how many of it show before the person asks for more. */
type Kind = 'chats' | 'found';
export type Most = Readonly<Record<Kind, number>>;
/** Fewer than one page of the runtime's search, so what is left out is known to exist. */
export const fewest: Most = { chats: 8, found: 20 };
const many = 50;

export type Hit = Extract<Item, { type: 'chat' | 'found' }>;
export type Action = Extract<MenuItem, { icon: unknown }>;
export type Row =
  | { key: string; hit: Hit }
  /** Shows more of its kind. `next` is the first one it would add. */
  | { key: string; hit?: never; more: Kind; next: string }
  /** A number to talk to. Only choosing it asks WhatsApp. */
  | { key: string; hit?: never; dial: Dial }
  /** `asked` when the text is of its own label: not empty, nor only the name of its chat. */
  | { key: string; hit?: never; action: Action; asked: boolean };
/** Things to do. Those of a chat are found by its name too. */
export type Group = {
  key: string;
  name: string;
  chat?: string;
  actions: readonly Action[];
  /** They are still to come. */
  waiting?: boolean;
};
type Section = {
  key: string;
  name: string;
  rows: readonly Row[];
  /** What is missing from the rows, in a word or two. */
  note: string | null;
};
export type Finding = {
  sections: readonly Section[];
  /** The part of the list with the messages shown, to read the names in them. */
  messages: [first: number, end: number];
  /** An answer is still to come. */
  waiting: boolean;
};

/** What the window shows of a list: the chats of late, or what its search found, each kind apart. */
export function findingOf(
  items: readonly Item[],
  query: string,
  groups: readonly Group[],
  most: Most = fewest,
  dials: readonly Dial[] = [],
  /** More than one account is on screen, so each number asks which one talks. */
  several = false,
): Finding {
  const wanted = plainSearch(query.trim());
  const only = <Type extends Hit['type']>(type: Type) =>
    items.filter(
      (item): item is Extract<Hit, { type: Type }> => item.type === type,
    );
  const waiting = new Set(
    items.flatMap((item) =>
      item.type === 'note' && item.waiting ? [item.key] : [],
    ),
  );
  const short = !!wanted && graphemes(wanted).length < searchMinimum;
  const chats = only('chat');
  const messages = only('found');
  if (!wanted)
    // The list starts with the pinned ones, which can be old.
    chats.sort(
      ({ chat: one }, { chat: other }) =>
        (other.timestamp ?? 0) - (one.timestamp ?? 0),
    );
  const section = (
    key: Kind,
    name: string,
    hits: readonly Hit[],
    next = hits[most[key]],
  ): Section => ({
    key,
    name,
    rows: [
      ...hits.slice(0, most[key]).map((hit) => ({ key: hit.key, hit })),
      // Without a text there are only those of late.
      ...(wanted && next
        ? [{ key: `more:${key}`, more: key, next: next.key }]
        : []),
    ],
    note: next
      ? null
      : key === 'found' && short
        ? `${searchMinimum} letras ou mais`
        : waiting.has(`note:${key}`)
          ? 'Procurando…'
          : null,
  });
  const row = (dial: Dial): Row => ({ key: dial.key, dial });
  const phones = [...new Set(dials.map(({ phone }) => phone))];
  /** Until the chats are read, one of them can be the one with the number. */
  const numbers: Section[] = waiting.has('note:chats')
    ? []
    : several
      ? phones.map((phone) => ({
          key: `number:${phone}`,
          name: `Conversar com ${formatPhone(phone)}`,
          rows: dials.filter((dial) => dial.phone === phone).map(row),
          note: null,
        }))
      : [
          {
            key: 'number',
            name: phones.length > 1 ? 'Números' : 'Número',
            rows: dials.map(row),
            note: null,
          },
        ];
  const first = items.findIndex(({ type }) => type === 'found');
  return {
    sections: [
      section('chats', wanted ? 'Conversas' : 'Recentes', chats),
      ...numbers,
      section('found', 'Mensagens', messages),
      ...groups.map(({ key, name, chat = '', actions, waiting = false }) => {
        const matches = (text: string) => plainSearch(text).includes(wanted);
        return {
          key,
          name,
          rows: actions
            .filter(({ label }) => matches(label) || matches(chat))
            .map((action) => ({
              key: `${key}:${action.label}`,
              action,
              asked: !!wanted && matches(action.label),
            })),
          note: waiting ? 'Procurando…' : null,
        };
      }),
    ].filter(({ rows, note }) => rows.length || note),
    messages:
      first >= 0
        ? [first, first + most.found]
        : // What the first pages had is hidden, and the next ones can have more.
          waiting.has('note:found')
          ? [items.length, items.length]
          : [0, 0],
    waiting: waiting.size > 0,
  };
}

export const withMore = (most: Most, kind: Kind): Most => ({
  ...most,
  [kind]: most[kind] + many,
});

/**
 * What Enter chooses: where the arrows are, else the first chat, number or message. An action only once
 * nothing better can still come, and only when its label was written: Enter
 * does nothing to a chat by surprise.
 */
export function chosenIn(
  { sections, waiting }: Finding,
  cursor: string | null,
): Row | undefined {
  const rows = sections.flatMap(({ rows }) => rows);
  return (
    rows.find(({ key }) => key === cursor) ??
    rows.find((row) => row.hit ?? 'dial' in row) ??
    (waiting ? undefined : rows.find((row) => 'action' in row && row.asked))
  );
}

/** The next row, or the one before, going around at the ends. */
export function besides(
  { sections }: Finding,
  from: Row | undefined,
  step: 1 | -1,
): string | null {
  const rows = sections.flatMap(({ rows }) => rows);
  const at = rows.findIndex(({ key }) => key === from?.key);
  const to = at < 0 && step < 0 ? rows.length - 1 : at + step;
  return rows.at(to % rows.length)?.key ?? null;
}
