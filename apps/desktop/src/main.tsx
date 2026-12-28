import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './accounts.ts';
import { App, Problem } from './App.tsx';
import { call, setVisible, subscribe } from './bridge.ts';
import './theme.css';
import './app.css';

const root = createRoot(document.getElementById('root')!);
const accounts = new Accounts(call);

document.addEventListener('visibilitychange', () => {
  void setVisible(!document.hidden);
});
subscribe(accounts.receive).then(
  () =>
    root.render(
      <StrictMode>
        <App accounts={accounts} />
      </StrictMode>,
    ),
  (reason: unknown) => root.render(<Problem reason={String(reason)} />),
);
void setVisible(!document.hidden);
