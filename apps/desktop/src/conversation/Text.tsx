import {
  Fragment,
  createContext,
  memo,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import type { AccountView } from '../accounts.ts';
import type { Doing } from '../actions/doing.ts';
import { below, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { formatPhone, safeText, withNames } from '../list/text.ts';
import type { Named } from '../list/text.ts';
import { invitedBy } from '../list/typed.ts';
import { pnOf } from './contacts.ts';
import { parseText } from './format.ts';
import { addressOf, openLink } from './link.ts';
import type { Inline } from './format.ts';
import type { People } from './people.ts';
import { pressed } from './pressed.ts';

/** Who is who in the account on screen. */
export const PeopleContext = createContext<People | null>(null);

/** Where a link that cannot be opened is told. */
export const LinkContext = createContext<Doing | null>(null);

/** What the messages of an open conversation can do there. Elsewhere there is none. */
export const SharingContext = createContext<{
  account: AccountView;
  /** Goes to a chat of the account. */
  onChat: (jid: string) => void;
  /**
   * Opens the card of a person there, by the name they came with. `text` is for the box of the
   * chat with them, if the person goes there.
   */
  onPerson: (
    jid: string,
    at: MenuPlace,
    called: string | null,
    text?: string,
  ) => void;
} | null>(null);

/** A number in a message. A click says whose it is and asks nothing: "Conversar" is there. */
function Phone({
  phone,
  title = formatPhone(phone),
  brings = '',
  children,
}: {
  phone: string;
  /** What it is, whole. */
  title?: string;
  brings?: string;
  children: string;
}) {
  const sharing = useContext(SharingContext);
  const pn = pnOf(phone);
  if (!sharing || !pn) return children;
  return (
    <span
      className="link"
      title={title}
      {...pressed((event) => {
        // Who came with the keyboard goes back to the number.
        if (!event.detail) event.stopPropagation();
        sharing.onPerson(pn, below(event.currentTarget), null, brings);
      })}
      {...opens('dialog')}
    >
      {children}
    </span>
  );
}

export function Link({ text, before = '' }: { text: string; before?: string }) {
  const doing = useContext(LinkContext)!;
  const talks = useContext(SharingContext) !== null;
  const address = addressOf(before + text);
  if (address === null) return text;
  const invited = talks && invitedBy(address);
  if (invited)
    return (
      <Phone phone={invited.phone} title={address} brings={invited.text}>
        {text}
      </Phone>
    );
  return (
    <span
      className="link"
      role="link"
      title={address}
      onClick={() => {
        // The end of a selection is no click.
        if (getSelection()?.isCollapsed !== false) openLink(address, doing);
      }}
    >
      {text}
    </span>
  );
}

/** Puts names in a text for who it mentions. Drawn again only when one of them changes. */
export function useNames(
  mentions: readonly string[],
): (text: string) => Named[] {
  const people = useContext(PeopleContext)!;
  // Names have no line breaks.
  const names = useSyncExternalStore(people.subscribe, () =>
    mentions.map(people.mentioned).join('\n'),
  );
  return useMemo(() => {
    const known = names.split('\n');
    return (text) =>
      withNames(text, mentions, (jid) => known[mentions.indexOf(jid)]!);
  }, [mentions, names]);
}

const drawn = (parts: readonly Named[]): ReactNode[] =>
  parts.map(({ text, mention }, index) =>
    mention ? (
      <bdi key={index} className="mention">
        {text}
      </bdi>
    ) : (
      text
    ),
  );

export const inline = (
  nodes: readonly Inline[],
  named: (text: string) => Named[],
  /** Not in a quote, which can cut an address short. */
  links = true,
): ReactNode[] =>
  nodes.map((node, index) => {
    if (typeof node === 'string')
      return <Fragment key={index}>{drawn(named(node))}</Fragment>;
    switch (node.type) {
      case 'bold':
        return (
          <strong key={index}>{inline(node.children, named, links)}</strong>
        );
      case 'italic':
        return <em key={index}>{inline(node.children, named, links)}</em>;
      case 'strike':
        return <s key={index}>{inline(node.children, named, links)}</s>;
      case 'code':
        return <code key={index}>{drawn(named(node.text))}</code>;
      case 'link':
        return links ? (
          <Link key={index} text={node.text} before={node.before ?? ''} />
        ) : (
          node.text
        );
      case 'phone':
        return links ? (
          <Phone key={index} phone={node.phone}>
            {node.text}
          </Phone>
        ) : (
          node.text
        );
    }
  });

/** What a person wrote, with WhatsApp's bold, lists and the like. */
export const Text = memo(function Text({
  text,
  mentions,
}: {
  text: string;
  mentions: readonly string[];
}) {
  const named = useNames(mentions);
  const blocks = useMemo(() => parseText(safeText(text)), [text]);
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'code':
        return (
          <pre key={index}>
            <span className="selectable">{drawn(named(block.text))}</span>
          </pre>
        );
      case 'quote':
        return (
          <blockquote key={index} dir="auto">
            <span className="selectable">{inline(block.children, named)}</span>
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={at} dir="auto">
            <span className="selectable">{inline(item, named)}</span>
          </li>
        ));
        return block.start === null ? (
          <ul key={index}>{items}</ul>
        ) : (
          <ol key={index} start={block.start}>
            {items}
          </ol>
        );
      }
      case 'text':
        return (
          <span key={index} className="text selectable">
            {inline(block.children, named)}
          </span>
        );
    }
  });
});
