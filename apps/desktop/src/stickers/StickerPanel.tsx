import { useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { Nothing } from '../list/Nothing.tsx';
import { Cell } from './Cell.tsx';
import { lookOf, panel } from './favoring.ts';
import type { Favoring, Look } from './favoring.ts';
import { filesOf } from './files.ts';
import { emptyWords, moreWords, shelfNames, step } from './shelf.ts';
import type { ShelfName, Sticker } from './shelf.ts';
import { isTrouble, keepShelf, lastShelf, useShelves } from './shelves.ts';
import type { Shown } from './shelves.ts';
import './stickers.css';

const tabs: Record<ShelfName, { icon: IconName; title: string }> = {
  favorites: { icon: 'heart', title: 'Favoritas' },
  recent: { icon: 'clock', title: 'Recentes' },
};

const has = (shown: Shown | null): boolean =>
  shown !== null && !isTrouble(shown) && shown.stickers.length > 0;

/** While a list is read: the places of the first ones, and words only for who does not see. */
const Waiting = () => (
  <div className="grid waiting" role="status" aria-label="Carregando">
    {Array.from({ length: 12 }, (_, place) => (
      <span key={place} />
    ))}
  </div>
);

/**
 * The stickers of the account: the favorites of WhatsApp, and those sent of late. A click, or
 * Enter, sends one, once, and whoever opened it closes it. Esc and a click elsewhere only close it,
 * and the heart of one only changes whether it is a favorite.
 */
export function StickerPanel({
  account,
  favoring,
  at,
  onSend,
  onClose,
}: {
  account: string;
  favoring: Favoring;
  at: MenuPlace;
  onSend: (sticker: Sticker, url: string, picture: Element) => void;
  onClose: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const { shelves, settle, retry } = useShelves(account, favoring);
  const wishes = useSyncExternalStore(favoring.subscribe, favoring.snapshot);
  const [picked, setPicked] = useState(lastShelf);
  /** The list that was gone to comes from its side. */
  const [way, setWay] = useState<'left' | 'right'>();
  const [cursor, setCursor] = useState(0);
  const whole = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const files = filesOf(account);
  const { favorites, recent } = shelves;
  const tab =
    picked ?? (has(favorites) || !has(recent) ? 'favorites' : 'recent');
  // Where it opens is known once both are, and then only the person changes it: what comes later
  // would change it under the mouse.
  if (!picked && favorites && recent) setPicked(tab);
  const shown = picked ? shelves[tab] : null;
  const known = favorites && !isTrouble(favorites) ? favorites : null;
  const lookAt = (sha256: string): Look | null =>
    known &&
    lookOf(
      wishes,
      sha256,
      panel,
      known.stickers.some((one) => one.sha256 === sha256),
    );

  const open = (name: ShelfName) => {
    if (name === picked) return;
    if (name !== tab) setWay(name === 'recent' ? 'right' : 'left');
    if (name === 'favorites') settle();
    keepShelf(name);
    setPicked(name);
    setCursor(0);
  };
  const cells = () =>
    whole.current!.querySelectorAll<HTMLButtonElement>('.cell');
  const seen = (stop: HTMLElement | undefined) => {
    stop?.focus({ preventScroll: true });
    stop?.scrollIntoView({ block: 'nearest' });
  };
  const goTo = (place: number) => {
    setCursor(place);
    seen(cells()[place]);
  };
  const goToTab = (name: ShelfName) => {
    const all = whole.current!.querySelectorAll<HTMLElement>('[role=tab]');
    all[shelfNames.indexOf(name)]!.focus();
  };

  const onKey = (event: KeyboardEvent) => {
    const { key, repeat } = event;
    // Holding the key that opened it, or that sent one, is one press.
    if (repeat && /^(Enter| )$/.test(key)) return event.preventDefault();
    const target = event.target as HTMLElement;
    /** The one it is in, also from its heart. */
    const own = target.closest('.keeps');
    const place = [...cells()].findIndex((cell) => own?.contains(cell));
    if (key === 'Tab') {
      event.preventDefault();
      const at = place < 0 ? cursor : place;
      // The list, one sticker and its heart, and around again.
      const stops = [
        ...whole.current!.querySelectorAll<HTMLElement>(
          `[aria-selected=true], .nothing button, .keeps:nth-child(${at + 1}) > button`,
        ),
      ];
      const from = stops.indexOf(target);
      const to = from < 0 ? 1 : from + (event.shiftKey ? -1 : 1);
      setCursor(at);
      seen(stops.at(to % stops.length)!);
      return;
    }
    if (!/^Arrow/.test(key)) return;
    event.preventDefault();
    if (place >= 0) {
      const columns = getComputedStyle(grid.current!).gridTemplateColumns.split(
        ' ',
      ).length;
      const to = step(place, key, cells().length, columns);
      if (to === null) goToTab(tab);
      else goTo(to);
    } else if (target.role === 'tab' && /Left|Right/.test(key)) {
      const name = shelfNames[key === 'ArrowRight' ? 1 : 0]!;
      open(name);
      goToTab(name);
    } else if (key !== 'ArrowUp') goTo(cursor);
  };

  const stickers =
    !shown || isTrouble(shown)
      ? []
      : tab === 'favorites'
        ? shelves.placed
        : shown.stickers;
  let content;
  if (!shown) content = <Waiting />;
  else if (isTrouble(shown))
    content = (
      <div className="nothing" role="status">
        <Nothing icon="sticker" text={shown.trouble} />
        {shown.again && (
          <button
            type="button"
            onClick={() => {
              // It leaves with the words, and the keyboard would leave with it.
              goToTab(tab);
              retry();
            }}
          >
            Tentar de novo
          </button>
        )}
      </div>
    );
  else if (!stickers.length) {
    const words = emptyWords(tab, shown);
    content = words ? (
      <div className="nothing" role="status">
        <Nothing icon={tabs[tab].icon} text={words} />
      </div>
    ) : (
      <Waiting />
    );
  } else {
    const more = tab === 'favorites' && moreWords(shown);
    content = (
      <div
        ref={grid}
        key={tab}
        className="grid"
        role="group"
        aria-label={tabs[tab].title}
        data-side={way}
      >
        {stickers.map((sticker, place) => {
          const { sha256 } = sticker;
          const look = lookAt(sha256);
          return (
            <Cell
              key={sha256}
              sticker={sticker}
              place={place}
              files={files}
              grid={grid}
              chosen={place === cursor}
              heart={look}
              out={tab === 'favorites' && look === 'off'}
              onHeart={() => favoring.set(sha256, look === 'off')}
              onSend={(...sent) => {
                if (done.current) return;
                done.current = true;
                onSend(...sent);
              }}
            />
          );
        })}
        {more && <p className="more">{more}</p>}
      </div>
    );
  }
  return (
    <Floating
      role="dialog"
      label="Figurinhas"
      className="stickers"
      at={at}
      // It is over what scrolls and beside what does not.
      stays
      hearsTab
      onClose={onClose}
      onKey={onKey}
    >
      <div ref={whole} className="whole">
        <div className="tabs" role="tablist">
          {shelfNames.map((name) => (
            <button
              key={name}
              type="button"
              className="only-icon"
              role="tab"
              aria-label={tabs[name].title}
              title={tabs[name].title}
              aria-selected={name === tab}
              tabIndex={name === tab ? 0 : -1}
              onClick={() => open(name)}
            >
              <Icon name={tabs[name].icon} />
            </button>
          ))}
          <i className={tab} />
        </div>
        {content}
      </div>
    </Floating>
  );
}
