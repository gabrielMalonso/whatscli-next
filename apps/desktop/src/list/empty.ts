import type { IconName } from './icons.tsx';
import type { Filter } from './model.ts';

/**
 * `waiting` while there can still be more, and not that there is nothing. `icon` when it stands
 * alone in place of the rows, because there are none.
 */
export type Note = {
  type: 'note';
  key: string;
  text: string;
  waiting: boolean;
  icon?: IconName;
};

/** What a list says when nothing is in it. */
export const nothing: Record<Filter | 'starred', [IconName, string]> = {
  all: ['chat', 'Nenhuma conversa'],
  unread: ['read', 'Tudo lido'],
  agent: ['agent', 'Nada de agentes'],
  archived: ['archive', 'Nenhuma arquivada'],
  starred: ['star', 'Nenhuma favorita'],
};
