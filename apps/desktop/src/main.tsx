import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './accounts.ts';
import { App, Problem } from './App.tsx';
import { call, setVisible, subscribe } from './bridge.ts';
import { Everyone } from './conversation/people.ts';
import { Lists } from './list/model.ts';
import './theme.css';
import './app.css';
import './list/list.css';

const root = createRoot(document.getElementById('root')!);
const accounts = new Accounts(call);
const everyone = new Everyone(call);
const lists = new Lists(call, everyone);

document.addEventListener('visibilitychange', () => {
  void setVisible(!document.hidden);
});
subscribe((event) => {
  accounts.receive(event);
  everyone.receive(event);
  lists.receive(event);
}).then(
  () =>
    root.render(
      <StrictMode>
        <App accounts={accounts} lists={lists} />
      </StrictMode>,
    ),
  (reason: unknown) => root.render(<Problem reason={String(reason)} />),
);
void setVisible(!document.hidden);
