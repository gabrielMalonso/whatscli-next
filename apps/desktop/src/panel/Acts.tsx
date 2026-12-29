import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Part } from '../account.tsx';
import { below, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Menu } from '../actions/Menu.tsx';
import { writable } from '../conversation/address.ts';
import { marksOf, returnOf, snoozeItems } from '../list/chatItems.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import type { ChatRow } from '../list/rows.ts';
import { Muting } from '../muting/Muting.tsx';
import { backAt } from '../snoozing/times.ts';

/** One thing to do to the chat, or what was done, which it then takes back. */
function Act({
  icon,
  children,
  undo,
  menu = false,
  run,
}: {
  icon: IconName;
  children: ReactNode;
  /** What a click does once it is done. */
  undo?: string | undefined;
  menu?: boolean;
  run: (at: MenuPlace) => void;
}) {
  return (
    <button
      type="button"
      title={undo}
      aria-pressed={undo === undefined ? undefined : true}
      {...(menu && opens('menu'))}
      onClick={(event) => {
        // The second one of a double click would take it back.
        if (event.detail < 2) run(below(event.currentTarget));
      }}
    >
      <Icon name={icon} />
      {children}
    </button>
  );
}

/** What the menu of the chat does, where who it is with is said. */
export function Acts({
  part,
  jid,
  onSearch,
}: {
  part: Part;
  jid: string;
  onSearch: () => void;
}) {
  const { model, mutes, snoozes, doing, account } = part;
  useSyncExternalStore(model.subscribe, model.snapshot);
  useSyncExternalStore(mutes.subscribe, mutes.snapshot);
  const row = model.rowOf(jid);
  // One that the list did not read yet, as an archived one that a search found.
  useEffect(() => {
    if (!row) model.seek(jid);
  }, [model, jid, row]);
  /** As it was asked to be: archived, it leaves the list at once, until it is found again. */
  const [left, setLeft] = useState<ChatRow>();
  const chat = row ?? left;
  const [times, setTimes] = useState<MenuPlace | null>(null);
  const closeTimes = useCallback(() => setTimes(null), [setTimes]);
  const [muting, setMuting] = useState<ChatRow | null>(null);
  const marks = chat && marksOf(chat, part);
  const back = chat && returnOf(chat, part);
  const until = chat && snoozes.until(account.account, chat);
  const archived = chat?.archived === true;
  return (
    <>
      <div className="acts">
        <Act icon="search" run={onSearch}>
          Buscar
        </Act>
        {chat &&
          writable(jid) &&
          (mutes.has(account.account, chat.jids) ? (
            <Act
              icon="muted"
              undo="Reativar som das notificações"
              run={() =>
                void mutes.set(account.account, chat.jids, null, doing)
              }
            >
              Mudo
            </Act>
          ) : (
            <Act icon="bell" run={() => setMuting(chat)}>
              Silenciar
            </Act>
          ))}
        {/* An archived chat is not in the list. */}
        {marks &&
          !archived &&
          (back && until ? (
            <Act icon="clock" undo={back.label} run={back.run}>
              {`Até ${backAt(new Date(until), new Date())}`}
            </Act>
          ) : (
            <Act icon="clock" menu run={setTimes}>
              Adiar
            </Act>
          ))}
        {marks && (
          <Act
            icon={marks.archive.icon}
            undo={archived ? marks.archive.label : undefined}
            run={() => {
              setLeft({ ...chat, archived: !archived });
              marks.archive.run();
            }}
          >
            {archived ? 'Arquivada' : marks.archive.label}
          </Act>
        )}
      </div>
      {times && chat && (
        <Menu
          label="Adiar"
          items={snoozeItems(chat, part)}
          at={times}
          onClose={closeTimes}
        />
      )}
      {muting && (
        <Muting chat={muting} part={part} onClose={() => setMuting(null)} />
      )}
    </>
  );
}
