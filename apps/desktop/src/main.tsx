import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './accounts.ts';
import { App, Problem } from './App.tsx';
import { act, call, setVisible, subscribe } from './bridge.ts';
import { Closing } from './closing.ts';
import { Everyone } from './conversation/people.ts';
import { Writings } from './conversation/writing.ts';
import { openFiles } from './media/Media.tsx';
import { Lists } from './list/model.ts';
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
const closing = new Closing();

document.addEventListener('visibilitychange', () => {
  void setVisible(!document.hidden);
});
subscribe(
  (event) => {
    accounts.receive(event);
    everyone.receive(event);
    lists.receive(event);
    writings.receive(event);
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
          closing={closing}
        />
      </StrictMode>,
    ),
  (reason: unknown) => root.render(<Problem reason={String(reason)} />),
);
void setVisible(!document.hidden);
