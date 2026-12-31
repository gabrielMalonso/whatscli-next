import type { MouseEvent } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { Avatar } from '../list/Avatar.tsx';
import { IconButton } from '../list/IconButton.tsx';
import { unnamed } from '../list/text.ts';
import { detailsName } from '../panel/Details.tsx';
import type { History, HistoryView } from './history.ts';
import { isPerson } from './people.ts';
import type { People } from './people.ts';

/** Whose chat it is. A click on it opens the details; its own button, the search. */
export function Header({
  jid,
  title,
  whose,
  people,
  view,
  onDetails,
  onSearch,
  onSave,
}: {
  jid: string;
  title: string;
  whose: Named | null;
  people: People;
  view: HistoryView;
  onDetails: () => void;
  onSearch: () => void;
  /** Only for a person who can be saved, and is not. */
  onSave: (() => void) | null;
}) {
  const phone = isPerson(jid) ? people.phone(jid) : null;
  const detail = people.conflict(jid)
    ? 'número em conflito'
    : phone !== title
      ? phone
      : null;
  const onHeader = (event: MouseEvent) => {
    const button =
      event.target instanceof Element && event.target.closest('button');
    // Its own, or a number being selected.
    if (button && !button.matches('.about')) return;
    if (!button && getSelection()?.isCollapsed === false) return;
    onDetails();
  };
  return (
    <header onClick={onHeader}>
      <Avatar
        account={people.account}
        jid={jid}
        name={title === unnamed(jid) ? null : title}
      />
      <div className="who">
        <h2 className={title === unnamed(jid) ? 'unnamed' : undefined}>
          <button type="button" className="about" title={detailsName(jid)}>
            <bdi>{title}</bdi>
          </button>
        </h2>
        <div className="more-of-it">
          {whose && <Whose part={whose} />}
          {detail && <span className="detail">{detail}</span>}
          {view.chat?.archived && <span className="detail">arquivada</span>}
          {view.loaded && !people.agentsKnown && (
            <span
              className="detail long"
              title="Ainda não se sabe quais mensagens são de agentes"
            >
              ainda não se sabe quais mensagens são de agentes
            </span>
          )}
        </div>
      </div>
      {onSave && (
        <IconButton
          className="save only-icon"
          name="Salvar contato"
          icon="newPerson"
          onClick={onSave}
        />
      )}
      <IconButton
        className="find only-icon"
        name="Buscar na conversa"
        icon="search"
        onClick={onSearch}
      />
    </header>
  );
}

function late({ status, online, reason }: AccountView): string | null {
  if (status !== 'connected')
    return `As mensagens podem estar atrasadas.\n${reason ?? 'Conta desconectada.'}`;
  return online
    ? null
    : 'Esta conta está sem conexão com o WhatsApp. As mensagens podem estar atrasadas.';
}

/** What the person must know of the messages below: late, being looked for, or not read. */
export function Strips({
  account,
  view,
  history,
}: {
  account: AccountView;
  view: HistoryView;
  history: History;
}) {
  const delay = late(account);
  const strip =
    delay ??
    (view.reading === 'message'
      ? 'Procurando a mensagem na conversa…'
      : view.notice);
  return (
    <>
      {strip && (
        <div className="strip" role="status">
          <span>{strip}</span>
          {delay && account.command && <code>{account.command}</code>}
          {strip === view.notice && (
            <button type="button" onClick={history.dismiss}>
              Fechar
            </button>
          )}
        </div>
      )}
      {account.status === 'connected' && view.problem && (
        <div className="strip" role="alert">
          <span>{view.problem}</span>
          <button type="button" onClick={() => void history.refresh()}>
            Tentar de novo
          </button>
        </div>
      )}
    </>
  );
}
