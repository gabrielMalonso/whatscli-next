import { useEffect, useState, useSyncExternalStore } from 'react';
import { nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import type { Mute } from '../bridge.ts';
import { record } from '../json.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import type { Lists } from '../list/lists.ts';
import { text } from '../list/rows.ts';
import type { Mutes } from '../muting/mutes.ts';

const until = (time: number | null): string =>
  time === null
    ? ''
    : `Até ${new Date(time).toLocaleString('pt-BR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })}`;

/** The chats muted here, of every account. */
export function MutedChats({
  mutes,
  views,
  lists,
}: {
  mutes: Mutes;
  views: readonly AccountView[];
  lists: Lists;
}) {
  const muted = useSyncExternalStore(mutes.subscribe, mutes.snapshot);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = muted.flatMap((mute) => {
    const account = views.find((view) => view.account === mute.account);
    return account ? [{ mute, account }] : [];
  });
  // With none, there is nothing to say about them.
  if (!rows.length) return null;
  return (
    <>
      <h3>Conversas silenciadas</h3>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="muted-chats">
        {rows.map(({ mute, account }) => (
          <MutedChat
            key={`${mute.account} ${mute.jids[0]}`}
            mute={mute}
            account={account}
            views={views}
            lists={lists}
            onUnmute={(button) => {
              // The button goes, and the keyboard would go with it.
              button.closest<HTMLElement>('.body')!.focus();
              setProblem(null);
              void mutes.set(mute.account, mute.jids, null, {
                confirm: () => () => {},
                warn: setProblem,
              });
            }}
          />
        ))}
      </div>
    </>
  );
}

function MutedChat({
  mute: { jids, until: time },
  account,
  views,
  lists,
  onUnmute,
}: {
  mute: Mute;
  account: AccountView;
  views: readonly AccountView[];
  lists: Lists;
  onUnmute: (button: HTMLElement) => void;
}) {
  const jid = jids[0]!;
  const { people } = lists.of(account.account);
  useSyncExternalStore(people.subscribe, people.snapshot);
  const connected = account.status === 'connected';
  /** Undefined until the runtime says it: nothing of a chat is kept with its mute. */
  const [title, setTitle] = useState<string | null>();
  useEffect(() => {
    if (!connected) return;
    let here = true;
    people.want([jid]);
    call(account.account, { command: 'chat', jid }).then(
      (chat) => here && setTitle(text(record(chat)?.name)),
      () => here && setTitle(null),
    );
    return () => {
      here = false;
    };
  }, [account.account, connected, jid, people]);
  const known = people.known(jid, title);
  const name =
    known ??
    (connected
      ? title === undefined
        ? 'Carregando o nome…'
        : people.name(jid)
      : 'Conta desconectada');
  const more = [until(time), views.length > 1 && nameIn(views, account)]
    .filter(Boolean)
    .join(' · ');
  const act = `Reativar ${name}`;
  return (
    <div className="muted-chat">
      <Avatar account={account.account} jid={jid} name={known} />
      <span>
        <bdi>{name}</bdi>
        {more && <small>{more}</small>}
      </span>
      <button
        type="button"
        className="only-icon"
        aria-label={act}
        title={act}
        onClick={(event) => onUnmute(event.currentTarget)}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
