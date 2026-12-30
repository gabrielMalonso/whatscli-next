import { allInWords } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import type { Color } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { tinted } from '../tint.tsx';
import { unreadIn, unreadText } from '../unread.ts';
import { Drawer } from './Drawer.tsx';

/** Every account in one list. Its count is only of those that say theirs. */
export function Everything({
  views,
  color,
  current,
  onChoose,
}: {
  views: readonly AccountView[];
  color: Color;
  current: boolean;
  onChoose: () => void;
}) {
  const unread = unreadIn(views);
  return (
    <button
      type="button"
      className="account"
      title={allInWords(views)}
      aria-label={allInWords(views)}
      aria-current={current}
      onClick={onChoose}
    >
      <span {...tinted(color, 'tile account-all')} aria-hidden="true">
        <Icon name="all" />
        {unread.count > 0 && (
          <span className="unread">{unreadText(unread)}</span>
        )}
      </span>
      <Drawer name="Todas" />
    </button>
  );
}
