import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './accounts.ts';
import { App, Problem } from './App.tsx';
import { act, call, setVisible, setWaiting, subscribe } from './bridge.ts';
import { Doings } from './actions/doing.ts';
import { Closing } from './closing.ts';
import { Everyone } from './conversation/people.ts';
import { Writings } from './conversation/writing.ts';
import { Forwardings } from './forward/forwarding.ts';
import { openFiles } from './media/scene.tsx';
import { Lists } from './list/lists.ts';
import { Choices } from './notifications.ts';
import './theme.css';
import './app.css';
import './list/list.css';

const root = createRoot(document.getElementById('root')!);
const accounts = new Accounts(call);
const everyone = new Everyone(call);
const lists = new Lists(call, everyone);
const choices = new Choices(accounts, lists);
const writings = new Writings(act, call);
const doings = new Doings(act);
const forwardings = new Forwardings(act, call, doings, (waiting) => {
  void setWaiting(waiting);
});
const closing = new Closing();

// The menu of the web view offers to reload, which would lose what was written.
document.addEventListener('contextmenu', (event) => {
  if (!(event.target as Element).closest('input, textarea'))
    event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  void setVisible(!document.hidden);
});
subscribe(
  (event) => {
    accounts.receive(event);
    everyone.receive(event);
    lists.receive(event);
    writings.receive(event);
    forwardings.receive(event);
    openFiles.receive(event);
  },
  closing.show,
  choices.open,
).then(
  () =>
    root.render(
      <StrictMode>
        <App
          accounts={accounts}
          lists={lists}
          choices={choices}
          writings={writings}
          doings={doings}
          forwardings={forwardings}
          closing={closing}
        />
      </StrictMode>,
    ),
  (reason: unknown) => root.render(<Problem reason={String(reason)} />),
);
void setVisible(!document.hidden);
