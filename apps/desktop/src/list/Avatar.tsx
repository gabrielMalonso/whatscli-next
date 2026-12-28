import { Icon } from './icons.tsx';
import { hue, initials } from './text.ts';

/** In place of a photo: the initials, or who it is when there is no name to take them from. */
export function Avatar({ jid, name }: { jid: string; name: string | null }) {
  const letters = name === null ? '' : initials(name);
  return (
    <span className={`avatar person-${hue(jid)}`} aria-hidden="true">
      {letters || <Icon name={jid.endsWith('@g.us') ? 'group' : 'person'} />}
    </span>
  );
}
