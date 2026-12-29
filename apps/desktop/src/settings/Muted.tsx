import { useEffect, useState, useSyncExternalStore } from 'react';
import { Whose } from '../account.tsx';
import { nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import type { Mute, PreferenceValues } from '../bridge.ts';
import { record } from '../json.ts';
import { Avatar } from '../list/Avatar.tsx';
import type { Lists } from '../list/lists.ts';
import { text } from '../list/rows.ts';
import type { Mutes } from '../muting/mutes.ts';
import { colorOf } from './preferences.ts';

const until = (time: number | null): string =>
  time === null
    ? 'Sempre'
    : `Até ${new Date(time).toLocaleString('pt-BR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })}`;

/** The chats muted here, of every account. */
export function MutedChats({
  values,
  mutes,
  views,
  lists,
}: {
  values: PreferenceValues;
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
      <div className="box">
        {rows.map(({ mute, account }) => (
          <MutedChat
            key={`${mute.account} ${mute.jids[0]}`}
            mute={mute}
            account={account}
            values={values}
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
  values,
  views,
  lists,
  onUnmute,
}: {
  mute: Mute;
  account: AccountView;
  values: PreferenceValues;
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
  return (
    <div className="option">
      <Avatar account={account.account} jid={jid} name={known} />
      <span className="named">
        <bdi>{name}</bdi>
        <small>{until(time)}</small>
        {views.length > 1 && (
          <Whose
            part={{
              account,
              color: colorOf(values, views, account),
              called: nameIn(views, account),
            }}
          />
        )}
      </span>
      <button
        type="button"
        aria-label={`Reativar ${name}`}
        onClick={(event) => onUnmute(event.currentTarget)}
      >
        Reativar
      </button>
    </div>
  );
}
