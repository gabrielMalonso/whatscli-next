import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './accounts.ts';
import { Agents } from './agents/agents.ts';
import { App, Problem } from './App.tsx';
import { Order } from './bar/order.ts';
import {
  act,
  arrangeAccounts,
  call,
  cancelMedia,
  holdClosing,
  keepDrafts,
  keepPreferences,
  readDrafts,
  readPreferences,
  sendMedia,
  setMuted,
  setSnoozed,
  setVisible,
  subscribe,
} from './bridge.ts';
import type { PreferenceValues } from './bridge.ts';
import { Doings } from './actions/doing.ts';
import { Markings } from './actions/marking.ts';
import { Everyone } from './conversation/people.ts';
import { Writings } from './conversation/writing.ts';
import { Forwardings } from './forward/forwarding.ts';
import { Mutes } from './muting/mutes.ts';
import { Snoozes } from './snoozing/snoozes.ts';
import { WithAdding } from './managing/Adding.tsx';
import { openFiles, player } from './media/scene.tsx';
import { recordAs, recordings } from './recording/all.ts';
import { chooseMicrophone, hearSpeakers } from './recording/microphone.ts';
import { choosePhotoQuality, film, listen, remake } from './sending/picture.ts';
import { refuseStrayFiles } from './sending/given.ts';
import { chime, SentSound } from './sending/sent.ts';
import { sentStickers, stickerFiles } from './stickers/files.ts';
import { Shippings } from './sending/shipping.ts';
import { followKeyboard } from './keyboard.ts';
import { inOrder } from './receiving.ts';
import { againMs, whyOpen } from './closing.ts';
import { mac } from './conversation/typing.ts';
import { pictures } from './list/Avatar.tsx';
import { beTitleBar } from './titlebar.ts';
import { toasts } from './toasts/all.ts';
import { longMs } from './toasts/toasts.ts';
import { Lists } from './list/lists.ts';
import { Pendings } from './list/pending.ts';
import { Choices } from './notifications.ts';
import { glances } from './peeking/all.ts';
import { drawScrollbars } from './scrollbar.ts';
import { PreferencesContext } from './settings/context.ts';
import { dress, Preferences } from './settings/preferences.ts';
import { update } from './updating/told.ts';
import { followZoom } from './zoom.ts';
import './theme.css';
import './app.css';
import './motion.css';
import './list/list.css';

const root = createRoot(document.getElementById('root')!);
/**
 * The list measures its words before it draws them, so the letters of `theme.css` come first.
 * Without them the app opens all the same, with those of the system. The page has the style
 * sheet, which names them, only at `load`: it can come after this script. The large font of the
 * emoji begins to load here too, and nobody waits for it: the list measures again when it comes.
 */
const letters = new Promise((done) => addEventListener('load', done)).then(() =>
  Promise.allSettled(
    Array.from(document.fonts, (face) => {
      const loaded = face.load();
      return /^"?App Emoji"?$/.test(face.family) ? null : loaded;
    }),
  ),
);
const snoozes = new Snoozes(setSnoozed);
const pendings = new Pendings();
const accounts = new Accounts(call, snoozes, pendings);
const everyone = new Everyone(call);
const agents = new Agents(call, everyone, accounts);
const sentSound = new SentSound(call, chime);
let isSaid = false;
const writings = new Writings(everyone.reached(act), call, {
  sound: sentSound,
  keep: (...kept) =>
    keepDrafts(...kept).catch(() => {
      if (isSaid) return;
      isSaid = true;
      const text = 'Rascunhos não guardados';
      toasts.say({ account: null, kind: 'warning', text });
    }),
});
refuseStrayFiles();
followKeyboard();
beTitleBar();
drawScrollbars();
const shippings = new Shippings(
  {
    ship: (account, ticket, request, ...rest) => {
      const jid = everyone.of(account).placeOf(request.jid);
      return sendMedia(account, ticket, { ...request, jid }, ...rest);
    },
    act: everyone.reached(act),
    stop: cancelMedia,
    call,
    giveBack: (account, item) => writings.of(account).takeBack([item]),
    sound: sentSound,
    stuck: sentStickers,
    camera: {
      remake,
      film,
      listen,
      toUrl: (blob) => URL.createObjectURL(blob),
      dropUrl: (url) => URL.revokeObjectURL(url),
    },
  },
  holdClosing('voice'),
);
const lists = new Lists(call, everyone, snoozes, pendings, (account) => [
  writings.of(account),
  shippings.of(account),
  {
    unsent: () => recordings.unsent(account),
    subscribe: recordings.subscribe,
  },
]);
const choices = new Choices(accounts, lists);
const doings = new Doings(everyone.reached(act), holdClosing('delete'), toasts);
const markings = new Markings(
  {
    act,
    call,
    doings,
    pendings,
    reread: (account) => {
      const event = { type: 'changed', account } as const;
      accounts.receive(event);
      lists.receive(event);
    },
  },
  holdClosing('mark'),
);
const forwardings = new Forwardings(act, call, doings, holdClosing('forward'));
const mutes = new Mutes(setMuted);
/** The app was asked to end, and stayed open. */
const sayOpen = (loses: boolean): void => {
  const text = whyOpen({
    mac,
    loses,
    audio: recordings.holds() || shippings.holds(),
  });
  const passes = loses ? longMs : againMs;
  toasts.say({ account: null, kind: 'warning', text }, passes);
};
const order = new Order(accounts, arrangeAccounts, toasts);
/** Puts in use what the person chose in the settings. */
const prefer = (values: PreferenceValues): void => {
  dress(values);
  player.settle(Number(values.voiceRate));
  chooseMicrophone(values.microphone);
  recordAs({ clean: values.reduceNoise, volume: values.recordingVolume });
  hearSpeakers(values.speakers);
  choosePhotoQuality(values.photoQuality);
  sentSound.turn(values.soundSent);
};

// The menu of the web view offers to reload, which would lose what was written.
document.addEventListener('contextmenu', (event) => {
  if (!(event.target as Element).closest('input, textarea'))
    event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  void setVisible(!document.hidden);
  pictures.setVisible(!document.hidden);
});
subscribe(
  inOrder({
    snoozes,
    everyone,
    accounts,
    agents,
    lists,
    others: [
      writings,
      markings,
      forwardings,
      shippings,
      sentSound,
      mutes,
      openFiles,
      stickerFiles,
      pictures,
      glances,
    ],
  }),
  sayOpen,
  choices.open,
  (account) => {
    accounts.remove(account);
    writings.forget(account);
    markings.forget(account);
    glances.forget(account);
  },
  update.receive,
)
  // Without them the app opens all the same.
  .then(() => readDrafts().then(writings.restore, () => {}))
  .then(readPreferences)
  .finally(() => letters)
  .then(
    (values) => {
      const preferences = new Preferences(values, keepPreferences, prefer);
      agents.remember(preferences);
      snoozes.remember(preferences);
      followZoom(
        () => preferences.snapshot().zoom,
        (zoom) => void preferences.set({ zoom }),
      );
      root.render(
        <StrictMode>
          <PreferencesContext value={preferences}>
            <WithAdding accounts={accounts} onAdded={choices.choose}>
              {(add) => (
                <App
                  accounts={accounts}
                  agents={agents}
                  lists={lists}
                  choices={choices}
                  writings={writings}
                  shippings={shippings}
                  doings={doings}
                  markings={markings}
                  forwardings={forwardings}
                  mutes={mutes}
                  snoozes={snoozes}
                  toasts={toasts}
                  order={order}
                  onAdd={add}
                />
              )}
            </WithAdding>
          </PreferencesContext>
        </StrictMode>,
      );
    },
    (reason: unknown) => root.render(<Problem reason={String(reason)} />),
  );
void setVisible(!document.hidden);
