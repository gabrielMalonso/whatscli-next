import { memo } from 'react';
import type { ReactNode } from 'react';
import { safeText } from '../list/text.ts';
import { parseText } from './format.ts';
import type { Inline } from './format.ts';

export const inline = (nodes: readonly Inline[]): ReactNode[] =>
  nodes.map((node, index) => {
    if (typeof node === 'string') return node;
    switch (node.type) {
      case 'bold':
        return <strong key={index}>{inline(node.children)}</strong>;
      case 'italic':
        return <em key={index}>{inline(node.children)}</em>;
      case 'strike':
        return <s key={index}>{inline(node.children)}</s>;
      case 'code':
        return <code key={index}>{node.text}</code>;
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
export const Text = memo(({ text }: { text: string }) =>
  parseText(safeText(text)).map((block, index) => {
    switch (block.type) {
      case 'code':
        return <pre key={index}>{block.text}</pre>;
      case 'quote':
        return (
          <blockquote key={index} dir="auto">
            {inline(block.children)}
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={at} dir="auto">
            {inline(item)}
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
            {inline(block.children)}
          </span>
        );
    }
  }),
);
