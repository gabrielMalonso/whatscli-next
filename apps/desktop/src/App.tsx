import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AccountView, Accounts } from './accounts.ts';
import { call } from './bridge.ts';
import { Conversation } from './conversation/Conversation.tsx';
import { newestChat } from './newest.ts';
import type { Unread } from './unread.ts';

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

function explain(account: AccountView): string | null {
  if (account.status === 'connected' && !account.online)
    return 'O runtime responde, mas está sem conexão com o WhatsApp. As conversas podem estar atrasadas.';
  return account.reason;
}

const number = ({ count, more }: Unread): string =>
  `${count}${more ? '+' : ''}`;

function State({ account }: { account: AccountView }) {
  const [label, tone] = describe(account);
  return <span className={`state ${tone}`}>{label}</span>;
}

/** Nothing at zero, and a mark when a connected account's count is not known. */
function Count({ account: { status, unread } }: { account: AccountView }) {
  if (status !== 'connected' || unread?.count === 0) return null;
  const count = unread ? number(unread) : '?';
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
  const reason = explain(account);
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
        <dd>{account.unread ? number(account.unread) : 'Não se sabe'}</dd>
      </dl>
    </main>
  );
}

/** Until there is a list of chats to choose from: the newest one when the account opens. */
function Newest({ account }: { account: AccountView }) {
  const [jid, setJid] = useState<string | null>(null);
  const connected = account.status === 'connected';
  useEffect(() => {
    if (!connected || jid !== null) return;
    newestChat(call, account.account).then(setJid, () => {});
  }, [account.account, connected, jid]);
  return jid === null ? (
    <Details account={account} />
  ) : (
    <Conversation account={account} jid={jid} messageId={null} />
  );
}

export function App({ accounts }: { accounts: Accounts }) {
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
            aria-current={view === current}
            onClick={() => setChosen(view.account)}
          >
            <span className="name">{view.name}</span>
            <Count account={view} />
            <State account={view} />
          </button>
        ))}
      </nav>
      <Newest key={current.account} account={current} />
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
