import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { AccountView, Accounts } from './accounts.ts';
import { Icon } from './list/icons.tsx';
import { List } from './list/List.tsx';
import type { ListModel, Lists } from './list/model.ts';
import { initials } from './list/text.ts';
import { unreadText } from './unread.ts';

/** The state in words, and its tone in app.css. */
function describe({ status, online }: AccountView): [string, string] {
  switch (status) {
    case 'connecting':
      return ['Conectando', 'waiting'];
    case 'connected':
      // The runtime answers, but its own connection is not open.
      return online ? ['Conectada', 'good'] : ['Sem WhatsApp', 'waiting'];
    case 'offline':
      return ['Desconectada', 'bad'];
    case 'wrong-account':
      return ['Conta errada', 'bad'];
  }
}

function State({ account }: { account: AccountView }) {
  const [label, tone] = describe(account);
  return <span className={`state ${tone}`}>{label}</span>;
}

/** Nothing at zero, and a mark when a connected account's count is not known. */
function Count({ account: { status, unread } }: { account: AccountView }) {
  if (status !== 'connected' || unread?.count === 0) return null;
  const count = unread ? unreadText(unread) : '?';
  const label = unread
    ? `${count} conversas não lidas`
    : 'Conversas não lidas: não se sabe';
  return (
    <span className="unread" aria-label={label}>
      {count}
    </span>
  );
}

function Details({ account }: { account: AccountView }) {
  const { reason } = account;
  return (
    <main className="details">
      <h1>{account.name}</h1>
      {reason && (
        <p className="reason" role="status">
          {reason}
        </p>
      )}
      {account.command && (
        <pre className="command">
          <code>{account.command}</code>
        </pre>
      )}
      <dl>
        <dt>Estado</dt>
        <dd>
          <State account={account} />
        </dd>
        <dt>Número esperado</dt>
        <dd>+{account.account}</dd>
        <dt>Runtime</dt>
        <dd>{account.host ?? 'Neste computador'}</dd>
        <dt>Conversas não lidas</dt>
        <dd>{account.unread ? unreadText(account.unread) : 'Não se sabe'}</dd>
      </dl>
    </main>
  );
}

/** Stands where the conversation will be. */
function Conversation({
  jid,
  title,
}: {
  account: AccountView;
  jid: string;
  title: string;
  messageId: string | null;
}) {
  return (
    <div className="empty">
      <p>A conversa ainda não aparece nesta versão.</p>
      <p title={jid}>{title}</p>
    </div>
  );
}

/** The list and the conversation. In a narrow window, only one of them is on screen. */
function Chats({ account, model }: { account: AccountView; model: ListModel }) {
  const opened = useSyncExternalStore(model.subscribe, model.openedSnapshot);
  const [reading, setReading] = useState(false);
  const rows = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // Drawn at once, because a pane that is not on screen cannot take the keyboard.
  const showList = useCallback(() => flushSync(() => setReading(false)), []);
  return (
    <div className={reading ? 'chats reading' : 'chats'}>
      <List
        account={account}
        model={model}
        box={rows}
        onOpen={() => {
          flushSync(() => setReading(true));
          // Only in a narrow window, where the list just left the screen.
          back.current?.focus();
        }}
        onSearch={showList}
      />
      <main className="conversation">
        <button
          ref={back}
          type="button"
          className="back"
          onClick={() => {
            showList();
            rows.current?.focus();
          }}
        >
          <Icon name="back" /> Voltar
        </button>
        {opened ? (
          <Conversation
            key={`${opened.jid} ${opened.turn}`}
            account={account}
            jid={opened.jid}
            title={opened.title}
            messageId={opened.messageId}
          />
        ) : (
          <p className="empty">Escolha uma conversa</p>
        )}
      </main>
    </div>
  );
}

export function App({ accounts, lists }: { accounts: Accounts; lists: Lists }) {
  const views = useSyncExternalStore(accounts.subscribe, accounts.snapshot);
  const [chosen, setChosen] = useState<string | null>(null);
  const current = views.find((view) => view.account === chosen) ?? views[0];
  if (!current) return null;
  return (
    <div className="layout">
      <nav className="accounts" aria-label="Contas">
        {views.map((view) => (
          <button
            key={view.account}
            type="button"
            className="account"
            title={view.name}
            aria-current={view === current}
            onClick={() => setChosen(view.account)}
          >
            <span className="tile" aria-hidden="true">
              {initials(view.name) || view.account.slice(-2)}
            </span>
            <Count account={view} />
            <span className="name">{view.name}</span>
            <State account={view} />
          </button>
        ))}
      </nav>
      {current.status === 'connected' ? (
        <Chats
          key={current.account}
          account={current}
          model={lists.of(current.account)}
        />
      ) : (
        <Details account={current} />
      )}
    </div>
  );
}

/** Nothing can be shown without the accounts file. */
export function Problem({ reason }: { reason: string }) {
  return (
    <main className="details">
      <h1>Nenhuma conta aberta</h1>
      <p className="reason" role="alert">
        {reason}
      </p>
    </main>
  );
}
