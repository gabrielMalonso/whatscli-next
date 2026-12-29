import { Component, createRef } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../list/icons.tsx';
import { leave } from '../motion.ts';
import { endOf, follow } from './arrive.ts';
import type { Message } from './message.ts';
import { QuoteBox } from './Row.tsx';
import type { Author } from './Row.tsx';

type Props = {
  quote: Message | null;
  authorOf: (message: Message) => Author;
  onCancel: () => void;
};
type State = {
  /** Undefined until it is drawn once: what a chat opens with comes with the chat. */
  key: string | null | undefined;
  /** How it is drawn: from nothing, or in the place of another answer. */
  moves: 'comes' | 'turns' | undefined;
};

const areaNow = () => document.querySelector('.conversation .area');

/** The message being answered, over the text. Its room is there at once; the rest is drawn. */
export class Answering extends Component<Props, State> {
  override state: State = { key: undefined, moves: undefined };
  private readonly card = createRef<HTMLDivElement>();

  static getDerivedStateFromProps(
    { quote }: Props,
    { key: before }: State,
  ): State | null {
    const key = quote?.key ?? null;
    if (key === before) return null;
    const moves = before === undefined ? undefined : before ? 'turns' : 'comes';
    return { key, moves };
  }

  /** Where the end of the conversation was, if it is on screen and gets another place. */
  override getSnapshotBeforeUpdate(before: Props): number | null {
    const { quote } = this.props;
    if (before.quote?.key === quote?.key) return null;
    const card = this.card.current;
    if (card && !quote)
      leave(card, 'answering', () => true, card.parentElement!);
    const area = areaNow();
    return area && endOf(area);
  }

  override componentDidUpdate(_: Props, _1: State, end: number | null): void {
    if (end !== null) follow(areaNow() as HTMLElement, end);
  }

  override render(): ReactNode {
    const { quote, authorOf, onCancel } = this.props;
    if (!quote) return null;
    const author = authorOf(quote);
    return (
      <div
        ref={this.card}
        className="answering"
        role="group"
        aria-label={`Respondendo a ${author.name}`}
        data-moves={this.state.moves}
      >
        <QuoteBox
          key={quote.key}
          original={quote}
          quote={{
            jid: quote.jid,
            id: quote.id,
            participant: null,
            deleted: quote.deletion !== null,
            text: quote.text,
            mentions: quote.mentions,
            contentType: quote.contentType,
          }}
          author={author}
        />
        <button
          type="button"
          className="cancel only-icon"
          aria-label="Cancelar a resposta"
          onClick={onCancel}
        >
          <Icon name="close" />
        </button>
      </div>
    );
  }
}
