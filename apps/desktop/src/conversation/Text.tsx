import {
  Fragment,
  createContext,
  memo,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { safeText, withNames } from '../list/text.ts';
import type { Named } from '../list/text.ts';
import { parseText } from './format.ts';
import type { Inline } from './format.ts';
import type { People } from './people.ts';

/** Who is who in the account on screen. */
export const PeopleContext = createContext<People | null>(null);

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
): ReactNode[] =>
  nodes.map((node, index) => {
    if (typeof node === 'string')
      return <Fragment key={index}>{drawn(named(node))}</Fragment>;
    switch (node.type) {
      case 'bold':
        return <strong key={index}>{inline(node.children, named)}</strong>;
      case 'italic':
        return <em key={index}>{inline(node.children, named)}</em>;
      case 'strike':
        return <s key={index}>{inline(node.children, named)}</s>;
      case 'code':
        return <code key={index}>{drawn(named(node.text))}</code>;
      case 'link':
        // Text, not a link: nothing here leaves the window.
        return (
          <span key={index} className="link">
            {node.text}
          </span>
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
        return <pre key={index}>{drawn(named(block.text))}</pre>;
      case 'quote':
        return (
          <blockquote key={index} dir="auto">
            {inline(block.children, named)}
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={at} dir="auto">
            {inline(item, named)}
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
          <span key={index} className="text">
            {inline(block.children, named)}
          </span>
        );
    }
  });
});
