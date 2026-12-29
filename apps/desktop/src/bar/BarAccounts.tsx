import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { describe } from '../account.tsx';
import { AccountPicture } from '../AccountPicture.tsx';
import { isOn, nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import type { Color, PreferenceValues } from '../bridge.ts';
import { showAbove } from '../closing.ts';
import { Icon } from '../list/icons.tsx';
import { colorOf } from '../settings/preferences.ts';
import { tinted } from '../tint.tsx';
import { unreadInWords, unreadText } from '../unread.ts';
import { drag, slide } from './dragging.ts';
import type { Order } from './order.ts';
import { moved } from './places.ts';

/** How many chats are unread, in the mark and in words. Nothing at zero. */
function countOf({ status, unread }: AccountView): [string, string] | null {
  if (status !== 'connected' || unread?.count === 0) return null;
  // A connected account's count can still not be known.
  if (!unread) return ['?', 'conversas não lidas: não se sabe'];
  return [unreadText(unread), unreadInWords(unread)];
}

/** One account in the bar: its picture or initials. All the rest is in its name and in the hint. */
function Account({
  account,
  called,
  color,
  current,
  onChoose,
  onPress,
  onKey,
}: {
  account: AccountView;
  called: string;
  color: Color;
  current: boolean;
  onChoose: () => void;
  onPress: (event: PointerEvent<HTMLElement>) => void;
  onKey: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const [state, tone, sign] = describe(account);
  const count = countOf(account);
  const words = [called, state, count?.[1]].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      className={isOn(account) ? 'account' : 'account faded'}
      data-account={account.account}
      // Also its name: what is drawn inside is hidden, so nothing is said twice.
      title={words}
      aria-current={current}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onClick={onChoose}
      onPointerDown={onPress}
      onKeyDown={onKey}
    >
      <span {...tinted(color, 'tile')} aria-hidden="true">
        <AccountPicture account={account} />
        {count && <span className="unread">{count[0]}</span>}
        {isOn(account) && (
          <span className={`sign ${tone}`}>{sign && <Icon name={sign} />}</span>
        )}
      </span>
    </button>
  );
}

/** The accounts of the bar, which the person puts in the order they want: straight in the bar. */
export function BarAccounts({
  views,
  values,
  current,
  order,
  onChoose,
  onArrange,
}: {
  views: readonly AccountView[];
  values: PreferenceValues;
  /** The one on screen, or null. */
  current: AccountView | null;
  order: Order;
  onChoose: (account: string) => void;
  /** Just before they change places. */
  onArrange: () => void;
}) {
  const failed = useSyncExternalStore(
    order.failed.subscribe,
    order.failed.snapshot,
  );
  /** Where the last one went, for a screen reader. */
  const [told, setTold] = useState('');
  const giveUp = useRef<() => void>(null);
  const numbers = views.map(({ account }) => account);
  // One came, left or was turned off meanwhile: what is dragged goes back.
  const all = views.map((view) => `${view.account} ${isOn(view)}`).join();
  useLayoutEffect(() => () => giveUp.current?.(), [all]);

  const tell = (accounts: readonly string[], account: string) => {
    const view = views.find((one) => one.account === account)!;
    const place = accounts.indexOf(account) + 1;
    setTold(`${nameIn(views, view)}, lugar ${place} de ${accounts.length}`);
  };
  const arrange = (accounts: string[], account: string) =>
    flushSync(() => {
      onArrange();
      void order.set(accounts);
      tell(accounts, account);
    });
  const onPress = (event: PointerEvent<HTMLElement>, account: string) => {
    const { button, ctrlKey, pointerType } = event;
    if (button !== 0 || ctrlKey || pointerType === 'touch') return;
    if (numbers.length < 2) return;
    giveUp.current?.();
    giveUp.current = drag(event.nativeEvent, event.currentTarget, (accounts) =>
      arrange(accounts, account),
    );
  };
  const onKey = (event: KeyboardEvent<HTMLElement>, account: string) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey, currentTarget } = event;
    if (!altKey || ctrlKey || metaKey || shiftKey) return;
    if (key !== 'ArrowUp' && key !== 'ArrowDown') return;
    event.preventDefault();
    giveUp.current?.();
    const from = numbers.indexOf(account);
    const to = from + (key === 'ArrowUp' ? -1 : 1);
    if (to < 0 || to >= numbers.length) return tell(numbers, account);
    const settle = slide(currentTarget.parentElement!, currentTarget);
    arrange(moved(numbers, from, to), account);
    // From its place, not from where the key before is still taking it.
    for (const motion of currentTarget.getAnimations()) motion.cancel();
    currentTarget.scrollIntoView({ block: 'nearest' });
    settle();
  };
  return (
    <>
      {views.map((view) => (
        <Account
          key={view.account}
          account={view}
          called={nameIn(views, view)}
          color={colorOf(values, views, view)}
          current={view === current}
          onChoose={() => onChoose(view.account)}
          onPress={(event) => onPress(event, view.account)}
          onKey={(event) => onKey(event, view.account)}
        />
      ))}
      <p className="told" role="status">
        {told}
      </p>
      {failed && (
        <p className="closing" popover="manual" ref={showAbove} role="alert">
          Não foi possível guardar a ordem das contas.
        </p>
      )}
    </>
  );
}
