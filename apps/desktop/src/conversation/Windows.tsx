import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { deletable, sameEmoji } from '../actions/doing.ts';
import { Menu } from '../actions/Menu.tsx';
import { Deleting } from '../deleting/Deleting.tsx';
import { EmojiPanel } from '../emoji/EmojiPanel.tsx';
import { Forward } from '../forward/Forward.tsx';
import { forwardable } from '../forward/forwarding.ts';
import type { Forwarding } from '../forward/forwarding.ts';
import { downloads } from '../media/downloading.ts';
import { downloadable } from '../media/downloads.ts';
import { AboutCard } from '../panel/About.tsx';
import { SelectBar } from '../select/Select.tsx';
import { Pinning } from '../pinning/Pinning.tsx';
import type { Acts } from './acting.ts';
import type { History } from './history.ts';
import { starring, tellsMore } from './menu.ts';
import type { Message } from './message.ts';
import type { People } from './people.ts';

/** What can be done with every chosen message, in place of the text box. */
export function ChoiceBar({
  acts: { acting, endChoice, setForwarded, setUnwanted, onWalk },
  picks,
}: {
  acts: Acts;
  picks: readonly Message[];
}) {
  const { chat, online, changing } = acting;
  const sources = picks.flatMap((message) => forwardable(message) ?? []);
  const starAll = starring(picks, acting);
  const files = picks.filter(downloadable);
  return (
    <SelectBar
      count={picks.length}
      actions={[
        {
          label: 'Favoritar',
          icon: 'star',
          // What takes no star is not deleted either, and that button says so.
          problem: starAll ? null : '',
          ...starAll,
          run: () => {
            starAll?.run();
            // Without a connection they stay chosen.
            if (online) endChoice();
          },
        },
        {
          label: 'Encaminhar',
          icon: 'share',
          problem:
            sources.length < picks.length
              ? 'Nem todas podem ser encaminhadas.'
              : null,
          run: () => setForwarded(sources),
        },
        {
          label: 'Apagar',
          icon: 'trash',
          problem: picks.every(
            (one) => deletable(one, chat) && !changing.has(one.key),
          )
            ? null
            : 'Nem todas podem ser apagadas.',
          run: () => setUnwanted(picks),
        },
      ]}
      main={{
        label: `Baixar (${files.length})`,
        full:
          files.length === 1
            ? 'Baixar 1 arquivo'
            : `Baixar ${files.length} arquivos`,
        icon: 'save',
        disabled: !files.length,
        run: ({ altKey }) => {
          endChoice();
          void downloads.startAll(chat.account, files, { ask: altKey });
        },
      }}
      onWalk={onWalk}
      onCancel={endChoice}
    />
  );
}

/** The menu or the window open for a message, each over the conversation. */
export function Windows({
  acts,
  account,
  whose,
  forwarding,
  pinned,
  latest,
  people,
  history,
}: {
  acts: Acts;
  account: AccountView;
  whose: Named | null;
  forwarding: Forwarding;
  /** The pinned messages, the newest first. */
  pinned: readonly Message[];
  /** A message as it is now. */
  latest: (message: Message) => Message;
  people: People;
  history: History;
}) {
  const { chat, online, doing, changing, reread } = acts.acting;
  const { forwarded, unwanted, pinning, menu, reacting } = acts;
  /** What a mention is called. */
  const name = people.mentioned;
  // As it is now: more people can have read it, or it can be gone.
  const told = acts.about && latest(acts.about.message);
  return (
    <>
      {forwarded && (
        <Forward
          account={account}
          whose={whose}
          sources={forwarded}
          forwarding={forwarding}
          onClose={(sent) => {
            acts.setForwarded(null);
            if (sent) acts.endChoice();
          }}
        />
      )}
      {unwanted && (
        <Deleting
          messages={unwanted}
          chat={chat}
          online={online}
          doing={doing}
          name={name}
          reread={reread}
          onClose={(done) => {
            acts.setUnwanted(null);
            if (done) acts.endChoice();
            else acts.back();
          }}
        />
      )}
      {pinning && (
        <Pinning
          message={latest(pinning)}
          pinned={pinned}
          chat={chat}
          online={online}
          doing={doing}
          changing={changing}
          name={name}
          reread={reread}
          onClose={() => {
            acts.setPinning(null);
            acts.back();
          }}
        />
      )}
      {menu && (
        <Menu
          label="Mensagem"
          items={menu.items}
          at={menu.at}
          onClose={acts.closeMenu}
        />
      )}
      {told && tellsMore(told) && (
        <AboutCard
          message={told}
          at={acts.about!.at}
          account={account}
          people={people}
          history={history}
          onClose={acts.closeAbout}
        />
      )}
      {reacting && (
        <EmojiPanel
          kind="emojiReacted"
          at={reacting.at}
          onClose={acts.endReacting}
          onPick={(emoji) => {
            const { message, target } = reacting;
            acts.endReacting();
            // As in the menu, the same one again takes it off.
            const mine = sameEmoji(emoji, latest(message).reaction);
            void doing.react(
              message,
              target,
              mine ? null : emoji,
              online,
              reread,
            );
          }}
        />
      )}
    </>
  );
}
