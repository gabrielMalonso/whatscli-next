import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { call, onChanged } from '../bridge.ts';
import { Avatar } from '../list/Avatar.tsx';
import { hue, noticeText, saidWithNames, unnamed } from '../list/text.ts';
import { copyText } from '../actions/copy.ts';
import { deletable, sameEmoji } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import { Menu } from '../actions/Menu.tsx';
import type { MenuItem } from '../actions/Menu.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Deleting } from '../deleting/Deleting.tsx';
import { Editing } from '../editing/Editing.tsx';
import { Icon } from '../list/icons.tsx';
import { Forward } from '../forward/Forward.tsx';
import { forwardable } from '../forward/forwarding.ts';
import { SelectBar } from '../select/Select.tsx';
import type { Forwarding, Source } from '../forward/forwarding.ts';
import { PinnedBar } from '../pinning/PinnedBar.tsx';
import { Pinning } from '../pinning/Pinning.tsx';
import { Panel, detailsName } from '../panel/Panel.tsx';
import type { PanelKind } from '../panel/Panel.tsx';
import { Composer } from './Composer.tsx';
import { MediaScene } from '../media/Media.tsx';
import { GroqKey } from '../media/Transcript.tsx';
import { Histories } from './history.ts';
import type { History } from './history.ts';
import { menuOf, pinnedMenu, starring, unreact } from './menu.ts';
import { itemsOf, kindOf, pinKey } from './message.ts';
import type { Item, Message, Sender } from './message.ts';
import { isPerson } from './people.ts';
import type { People } from './people.ts';
import { originals } from './quoted.ts';
import { Row } from './Row.tsx';
import { Scroller } from './Scroller.tsx';
import { LinkContext, PeopleContext } from './Text.tsx';
import { writable } from './address.ts';
import type { ChatAddress } from './address.ts';
import { clickedAround, giveBack, takeAway } from './typing.ts';
import { quotable, withOutgoing } from './writing.ts';
import type { Writing } from './writing.ts';
import type { OnFiles } from '../sending/Add.tsx';
import { ShippingContext } from '../sending/Shipment.tsx';
import { useGiven } from '../sending/given.ts';
import { TrayView } from '../sending/Tray.tsx';
import type { Shipping } from '../sending/shipping.ts';
import './conversation.css';

type Props = {
  account: AccountView;
  /** Says the account in the header and by the text box, when others are in the same list. */
  whose: Named | null;
  people: People;
  writing: Writing;
  shipping: Shipping;
  doing: Doing;
  forwarding: Forwarding;
  /** The text box, for whoever opens the chat to give it the keyboard. */
  box: RefObject<HTMLTextAreaElement | null>;
  jid: string;
  /** What the list calls it, until its own name is read. */
  title: string;
  /** The message to open at, or null for the newest. */
  messageId: string | null;
  /** Whether it is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** Changes when the same message is chosen again. */
  turn: number;
  /** What is open beside it. */
  panel: PanelKind | null;
  onPanel: (panel: PanelKind | null) => void;
};

const histories = new Histories(call);

/** One chat. Opening it marks nothing read; it sends only what the person writes in it. */
export function Conversation({ jid, ...props }: Props) {
  const id = props.account.account;
  const history = histories.of(props.people, id, jid, props.whose !== null);
  return (
    <PeopleContext value={props.people}>
      <LinkContext value={props.doing}>
        <Open key={`${id} ${history.jid}`} {...props} history={history} />
      </LinkContext>
    </PeopleContext>
  );
}

type Selected = { key: string | undefined; text: string };

/** The text selected inside one message, which is then what is copied. */
function readSelected(): Selected | null {
  const selection = getSelection();
  const node = selection?.anchorNode;
  const row = (node instanceof Element ? node : node?.parentElement)?.closest(
    '[data-key]',
  );
  return row instanceof HTMLElement && row.contains(selection!.focusNode)
    ? { key: row.dataset.key, text: selection!.toString() }
    : null;
}

function late({ status, online, reason }: AccountView): string | null {
  if (status !== 'connected')
    return `As mensagens podem estar atrasadas.\n${reason ?? 'Conta desconectada.'}`;
  return online
    ? null
    : 'O runtime está sem conexão com o WhatsApp. As mensagens podem estar atrasadas.';
}

function Open({
  account,
  whose,
  people,
  writing,
  shipping,
  doing,
  forwarding,
  box,
  history,
  title: listed,
  messageId,
  turn,
  shown,
  panel,
  onPanel,
}: Omit<Props, 'jid'> & { history: History }) {
  const id = account.account;
  const { jid } = history;
  const view = useSyncExternalStore(history.subscribe, history.snapshot);
  const version = useSyncExternalStore(people.subscribe, people.snapshot);
  const connected = account.status === 'connected';

  useEffect(() => {
    history.setOpen(true);
    return () => history.setOpen(false);
  }, [history]);
  useEffect(() => {
    if (!connected) return;
    void history.refresh();
    return onChanged(id, () => void history.refresh());
  }, [history, id, connected]);
  useEffect(() => {
    if (messageId !== null) history.seek(messageId, turn);
  }, [history, messageId, turn]);

  const senderOf = useCallback(
    (message: Message): Sender =>
      !message.fromMe
        ? 'other'
        : message.id !== null && people.isAgent(message.id)
          ? 'agent'
          : 'own',
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The answers of `people` change with each version.
    [people, version],
  );
  // Both addresses of a proven person, and only those the runtime named.
  const joined = view.chat?.joined ?? [];
  const named = (joined.includes(jid) ? joined : [jid]).join(' ');
  const jids = useMemo(() => named.split(' '), [named]);
  const outbox = useSyncExternalStore(writing.subscribe, writing.outbox);
  const shipments = useSyncExternalStore(shipping.subscribe, shipping.outbox);
  const outgoing = useMemo(
    () =>
      [...outbox, ...shipments]
        .filter((item) => jids.includes(item.jid))
        .sort((one, other) => one.at - other.at),
    [outbox, shipments, jids],
  );
  // The files chosen under the other address of a person are also for this chat.
  const holder = useSyncExternalStore(
    shipping.subscribe,
    () => jids.find((one) => shipping.tray(one)) ?? jid,
  );
  const tray = useSyncExternalStore(shipping.subscribe, () =>
    shipping.tray(holder),
  );
  const { messages, hasOlder, loaded } = view;
  const keyOf = useCallback(
    (messageId: string) => people.keyOf(messageId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The answers of `people` change with each version.
    [people, version],
  );
  const items = useMemo(
    () =>
      itemsOf(
        withOutgoing(messages, outgoing, id, hasOlder, keyOf),
        senderOf,
        new Date(),
      ),
    [messages, outgoing, id, hasOlder, keyOf, senderOf],
  );
  useEffect(() => {
    if (!loaded) return;
    writing.settle(jid, jids);
    // Two addresses that joined or separated can change the name on the header.
    people.reread(jid);
  }, [writing, people, loaded, jid, jids]);
  useEffect(() => {
    if (!loaded) return;
    writing.listed(jids, messages, keyOf);
    shipping.listed(jids, messages, keyOf);
  }, [writing, shipping, loaded, jids, messages, outgoing, keyOf]);
  // The runtime has it, and the next look at the journal can be a second away.
  const arrived = outgoing.some(({ messageId }) => messageId !== null);
  useEffect(() => {
    if (arrived && connected) void history.refresh();
  }, [history, arrived, connected]);
  const online = connected && !!account.online;
  const chat: ChatAddress = { account: id, jids, movedOn: people.movedOn };
  const onReply = useCallback(
    (message: Message) => {
      writing.quote(jid, message);
      box.current?.focus();
    },
    [writing, jid, box],
  );
  const [menu, setMenu] = useState<{
    items: readonly MenuItem[];
    at: MenuPlace;
  } | null>(null);
  const [key, askKey] = useState<'missing' | 'kept' | null>(null);
  const closeMenu = useCallback(() => setMenu(null), [setMenu]);
  const section = useRef<HTMLElement>(null);
  /** The keys of the messages being chosen, or null while none are. */
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const onChoose = useCallback(
    ({ key }: Message) =>
      setChosen((before) => {
        const now = new Set(before);
        if (!now.delete(key)) now.add(key);
        return now;
      }),
    [],
  );
  // As they are now, oldest first: one can be deleted while others are being chosen.
  const picks =
    chosen &&
    messages
      // One deleted for the account is not drawn, so nobody could take it out.
      .filter((one) => chosen.has(one.key) && kindOf(one) !== 'hidden')
      .reverse();
  const sources = picks?.flatMap((message) => forwardable(message) ?? []);
  const [forwarded, setForwarded] = useState<readonly Source[] | null>(null);
  const endChoice = useCallback(() => {
    // The text box is back before it gets the keyboard.
    flushSync(() => setChosen(null));
    giveBack(section.current!);
  }, []);
  const [unwanted, setUnwanted] = useState<readonly Message[] | null>(null);
  const [pinning, setPinning] = useState<Message | null>(null);
  const [editing, setEdited] = useState<Message | null>(null);
  const edited =
    editing && (messages.find(({ key }) => key === editing.key) ?? editing);
  const changing = useSyncExternalStore(doing.subscribe, doing.changing);
  // As the button went down: on macOS, the right button then selects the word under it.
  const selected = useRef<Selected | null>(null);
  const group = jid.endsWith('@g.us');
  const pinned = useMemo(() => new Set(view.pinned.map(pinKey)), [view.pinned]);
  useEffect(() => {
    if (loaded) doing.pinsSeen(jids, pinned);
    // Also as a change ends: a pin can show before nobody confirms it.
  }, [doing, loaded, jids, pinned, changing]);
  const acting = {
    chat,
    online,
    doing,
    changing,
    pinned,
    reread: history.refresh,
  };
  const itemsFor = (message: Message): MenuItem[] => {
    const picked = selected.current;
    return menuOf(message, acting, {
      copied:
        (picked?.key === message.key && picked.text) ||
        (message.text &&
          saidWithNames(message.text, message.mentions, people.mentioned)),
      onInfo: () => onPanel(message),
      onReply: () => onReply(message),
      onForward: () => setChosen(new Set([message.key])),
      onKey: () => askKey('kept'),
      onPin: () => setPinning(message),
      onEdit: () => setEdited(message),
      onDelete: () => setUnwanted([message]),
    });
  };
  const starAll = picks && starring(picks, acting);
  // The rows are drawn again only for what they show, so they get one function for ever.
  const latestItems = useRef(itemsFor);
  const latestActing = useRef(acting);
  useLayoutEffect(() => {
    latestItems.current = itemsFor;
    latestActing.current = acting;
  });
  const unreactOf = useCallback(
    (message: Message) => unreact(message, latestActing.current),
    [],
  );
  const openMenu = useCallback(
    (message: Message, at: MenuPlace) => {
      const items = latestItems.current(message);
      if (items.length) setMenu({ items, at });
    },
    [setMenu],
  );
  const reacting = useSyncExternalStore(doing.subscribe, doing.reacting);
  const reactingIn = ({ key, reaction }: Message): string | null => {
    const emoji = reacting.get(key);
    // The runtime already shows it.
    if (emoji === undefined || sameEmoji(emoji, reaction)) return null;
    return emoji ?? reaction;
  };
  const onCopy = useCallback(
    (text: string) => void copyText(text, doing),
    [doing],
  );
  const scroller = useRef<Scroller>(null);
  /** A draft keeps the message it answers, which can have been deleted meanwhile. */
  const latest = (message: Message) =>
    messages.find(({ key }) => key === message.key) ?? message;
  const onSend = () => {
    // Until it is read, nobody knows whether the draft is still for this address.
    if (
      loaded &&
      writing.send(jid, online, (message) => quotable(latest(message), chat))
    )
      scroller.current?.toEnd();
  };
  const joinedNow = jids.length > 1;
  const onFiles: OnFiles = (files, as, folders) =>
    void shipping.add(holder, joinedNow, files, as, folders);
  const { dropping, ...drop } = useGiven(
    // While messages are being chosen, the text box and its files are out of the way.
    loaded && !chosen && writable(jid) ? onFiles : null,
    shown,
  );
  const onShip = () => {
    if (!loaded) return;
    const message = writing.draft(jid)?.quote ?? null;
    const quote = message && {
      message,
      selector: quotable(latest(message), chat),
    };
    if (!shipping.send(holder, joinedNow, online, quote)) return;
    // The first file took the answer; the text that waits stays.
    if (quote) writing.quote(jid, null);
    scroller.current?.toEnd();
  };

  const uncertain = new Set(
    outgoing.flatMap(({ key, state }) => (state === 'uncertain' ? [key] : [])),
  );
  const authorOf = ({ fromMe, participant, jid }: Message) =>
    fromMe
      ? { name: 'Você', tone: null }
      : {
          name: people.name(participant ?? jid),
          tone: hue(participant ?? jid),
        };
  const loadedById = useMemo(() => originals(messages), [messages]);
  const row = (item: Item) => {
    const { message } = item;
    const quoted = message?.quote?.participant ?? null;
    const own = quoted !== null && people.isSelf(quoted);
    return (
      <Row
        key={item.key}
        id={item.key}
        message={message}
        notice={noticeText(item.pin, group ? null : title, people.mentioned)}
        day={item.day}
        joined={item.joined}
        sender={message ? senderOf(message) : 'other'}
        author={
          group && message?.participant && !message.fromMe && !item.joined
            ? people.name(message.participant)
            : null
        }
        quoted={
          !message?.quote
            ? null
            : own
              ? 'Você'
              : quoted
                ? people.name(quoted)
                : 'Mensagem'
        }
        quotedTone={quoted && !own ? hue(quoted) : null}
        original={
          (message?.quote?.id && loadedById.get(message.quote.id)) || null
        }
        pinned={message !== null && pinned.has(pinKey(message))}
        target={item.key === view.target?.key}
        onLanded={history.landed}
        readReceipts={account.readReceipts}
        unconfirmed={uncertain.has(item.key)}
        reacting={message ? reactingIn(message) : null}
        changing={(message && changing.get(message.key)) ?? null}
        onMenu={openMenu}
        unreactOf={unreactOf}
        chosen={chosen && chosen.has(item.key)}
        onChoose={onChoose}
      />
    );
  };
  const onRows = useCallback(
    (shown: readonly Item[]) => {
      const wanted = [jid];
      for (const { message, pin } of shown) {
        const { participant, fromMe } = message ?? pin ?? {};
        if (group && participant && !fromMe) wanted.push(participant);
        if (message?.quote?.participant) wanted.push(message.quote.participant);
        wanted.push(
          ...(message?.mentions ?? []),
          ...(message?.quote?.mentions ?? []),
        );
      }
      people.want(wanted);
    },
    [people, jid, group],
  );
  useLayoutEffect(() => people.want([jid]), [people, jid]);

  const title =
    view.loaded && people.answered(jid)
      ? people.name(jid, view.chat?.name)
      : listed;
  const phone = isPerson(jid) ? people.phone(jid) : null;
  const detail = people.conflict(jid)
    ? 'número em conflito'
    : phone !== title
      ? phone
      : null;
  const closePanel = useCallback(() => {
    // The conversation is on screen again before its box gets the keyboard.
    flushSync(() => onPanel(null));
    giveBack(section.current!);
  }, [onPanel]);
  const covered = () =>
    getComputedStyle(section.current!).visibility === 'hidden';
  // Nobody writes in a box they cannot see: the panel or the list can be over it. WebKit alone
  // still gives it the keys.
  useLayoutEffect(() => {
    const look = () => {
      if (covered()) takeAway(section.current!);
    };
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [panel, shown]);
  const onHeader = (event: MouseEvent) => {
    const button =
      event.target instanceof Element && event.target.closest('button');
    // Its own, or a number being selected.
    if (button && !button.matches('.about')) return;
    if (!button && getSelection()?.isCollapsed === false) return;
    onPanel('details');
  };
  const delay = late(account);
  const strip =
    delay ??
    (view.reading === 'message'
      ? 'Procurando a mensagem na conversa…'
      : view.notice);
  return (
    <div className="split">
      <section
        ref={section}
        className={panel ? 'conversation with-panel' : 'conversation'}
        {...drop}
        aria-label={title}
        onMouseDownCapture={() => {
          selected.current = readSelected();
        }}
        onClick={(event) =>
          clickedAround(box, event.target, () => scroller.current?.toEnd())
        }
      >
        <header onClick={onHeader}>
          <Avatar jid={jid} name={title === unnamed(jid) ? null : title} />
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
          <button
            type="button"
            className="find"
            aria-label="Buscar na conversa"
            title="Buscar na conversa"
            onClick={() => {
              flushSync(() => onPanel('search'));
              // Also when it was open already.
              section
                .current!.parentElement!.querySelector<HTMLElement>(
                  '.panel input',
                )
                ?.focus();
            }}
          >
            <Icon name="search" />
          </button>
        </header>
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
        {connected && view.problem && (
          <div className="strip" role="alert">
            <span>{view.problem}</span>
            <button type="button" onClick={() => void history.refresh()}>
              Tentar de novo
            </button>
          </div>
        )}
        {view.pinned.length > 0 && (
          <PinnedBar
            messages={view.pinned}
            name={people.mentioned}
            onOpen={history.go}
            onMenu={(message, at) =>
              setMenu({ items: pinnedMenu(message, acting, history.go), at })
            }
          />
        )}
        {view.loaded ? (
          <MediaScene
            account={id}
            history={history}
            connected={connected}
            shown={shown}
            onCopy={onCopy}
            onKey={askKey}
          >
            <ShippingContext value={shipping}>
              <Scroller
                ref={scroller}
                behind={tray !== null}
                items={items}
                target={view.target}
                hasOlder={view.hasOlder}
                top={
                  <p className="top">
                    {view.hasOlder
                      ? connected &&
                        !view.problem &&
                        'Carregando mensagens mais antigas…'
                      : items.length
                        ? 'Não há mensagens mais antigas guardadas.'
                        : 'Nenhuma mensagem guardada nesta conversa.'}
                  </p>
                }
                row={row}
                onOlder={history.older}
                place={history.place}
                onPlace={history.keep}
                onRows={onRows}
              />
              {edited && (
                <Editing
                  message={edited}
                  bubble={row({
                    key: edited.key,
                    day: null,
                    joined: true,
                    message: edited,
                  })}
                  chat={chat}
                  online={online}
                  doing={doing}
                  name={people.mentioned}
                  reread={history.refresh}
                  onClose={() => {
                    setEdited(null);
                    giveBack(section.current!);
                  }}
                />
              )}
            </ShippingContext>
          </MediaScene>
        ) : (
          <p className="top">
            {connected && !view.problem && 'Carregando as mensagens…'}
          </p>
        )}
        {picks && sources ? (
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
        ) : (
          <Composer
            whose={whose}
            writing={writing}
            jid={jid}
            box={box}
            authorOf={authorOf}
            latest={latest}
            onSend={onSend}
            onFiles={loaded ? onFiles : null}
            behind={tray !== null}
          />
        )}
        {dropping && <p className="dropping">Solte aqui para anexar</p>}
        {tray && (
          <TrayView
            key={holder}
            tray={tray}
            shipping={shipping}
            jid={holder}
            title={title}
            whose={whose}
            onFiles={onFiles}
            onSend={onShip}
            back={box}
          />
        )}
        {key && (
          <GroqKey
            known={key}
            onClose={() => {
              askKey(null);
              giveBack(section.current!);
            }}
          />
        )}
        {forwarded && (
          <Forward
            account={account}
            whose={whose}
            sources={forwarded}
            forwarding={forwarding}
            onClose={(sent) => {
              setForwarded(null);
              if (sent) endChoice();
            }}
          />
        )}
        {unwanted && (
          <Deleting
            messages={unwanted}
            chat={chat}
            online={online}
            doing={doing}
            reread={history.refresh}
            onClose={(done) => {
              setUnwanted(null);
              if (done) endChoice();
              else giveBack(section.current!);
            }}
          />
        )}
        {pinning && (
          <Pinning
            message={latest(pinning)}
            pinned={view.pinned}
            chat={chat}
            online={online}
            doing={doing}
            changing={changing}
            name={people.mentioned}
            reread={history.refresh}
            onClose={() => {
              setPinning(null);
              giveBack(section.current!);
            }}
          />
        )}
        {menu && (
          <Menu
            label="Mensagem"
            items={menu.items}
            at={menu.at}
            onClose={closeMenu}
          />
        )}
      </section>
      {panel && (
        <Panel
          kind={
            typeof panel === 'object'
              ? // As it is now: more people can have read it.
                (messages.find(({ key }) => key === panel.key) ?? panel)
              : panel
          }
          whose={whose}
          account={account}
          people={people}
          doing={doing}
          jid={jid}
          title={title}
          history={history}
          shown={shown}
          onKind={onPanel}
          onClose={closePanel}
          onOpen={(messageId) => {
            // Over the conversation, it would hide the message.
            if (covered()) closePanel();
            history.go(messageId);
          }}
        />
      )}
    </div>
  );
}
