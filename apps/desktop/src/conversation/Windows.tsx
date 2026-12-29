import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { deletable, sameEmoji } from '../actions/doing.ts';
import { Menu } from '../actions/Menu.tsx';
import { Deleting } from '../deleting/Deleting.tsx';
import { EmojiPanel } from '../emoji/EmojiPanel.tsx';
import { Forward } from '../forward/Forward.tsx';
import { forwardable } from '../forward/forwarding.ts';
import type { Forwarding } from '../forward/forwarding.ts';
import { SelectBar } from '../select/Select.tsx';
import { Pinning } from '../pinning/Pinning.tsx';
import type { Acts } from './acting.ts';
import { starring } from './menu.ts';
import type { Message } from './message.ts';
import type { People } from './people.ts';

/** What can be done with every chosen message, in place of the text box. */
export function ChoiceBar({
  acts: { acting, endChoice, setForwarded, setUnwanted },
  picks,
}: {
  acts: Acts;
  picks: readonly Message[];
}) {
  const { chat, online, changing } = acting;
  const sources = picks.flatMap((message) => forwardable(message) ?? []);
  const starAll = starring(picks, acting);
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
  name,
}: {
  acts: Acts;
  account: AccountView;
  whose: Named | null;
  forwarding: Forwarding;
  /** The pinned messages, the newest first. */
  pinned: readonly Message[];
  /** A message as it is now. */
  latest: (message: Message) => Message;
  /** What a mention is called. */
  name: People['mentioned'];
}) {
  const { chat, online, doing, changing, reread } = acts.acting;
  const { forwarded, unwanted, pinning, menu, reacting } = acts;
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
