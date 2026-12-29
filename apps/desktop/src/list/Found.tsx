import { Icon } from './icons.tsx';
import { spansOf } from './previews.ts';
import type { Brief } from './previews.ts';
import { excerpt, saidWithNames } from './text.ts';
import type { Span } from './text.ts';

export const Spans = ({ spans }: { spans: readonly Span[] }) =>
  spans.map(({ text, style }, index) => (
    <span key={index} className={style}>
      {text}
    </span>
  ));

/** A line of a message that a search found, around what matched, or its start without one. */
export function Found({
  brief,
  text,
  query,
  name,
  author = '',
}: {
  brief: Brief;
  text: string;
  query: string;
  name: (jid: string) => string;
  author?: string;
}) {
  // Looked for among the names: a cut in the middle of a mention would show its number.
  const part =
    query && excerpt(saidWithNames(text, brief.mentions, name), query);
  return (
    <span className="preview">
      {brief.icon && <Icon name={brief.icon} />}
      <bdi>
        {author}
        {part ? (
          <>
            {part.before}
            <mark>{part.match}</mark>
            {part.after}
          </>
        ) : (
          <Spans spans={spansOf(brief, name)} />
        )}
      </bdi>
    </span>
  );
}
