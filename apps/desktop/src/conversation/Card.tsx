import { useContext } from 'react';
import { below, opens } from '../actions/Floating.tsx';
import { invitedBy } from '../list/typed.ts';
import { Thumbnail } from '../media/scene.tsx';
import type { Card } from './card.ts';
import { pnOf } from './contacts.ts';
import { openLink } from './link.ts';
import { LinkContext, SharingContext, Text } from './Text.tsx';
import './card.css';

/** The page or the map opens in the browser, only on a click. A link to a person says whose it is. */
function Opens({ card }: { card: Exclude<Card, { kind: 'poll' }> }) {
  const doing = useContext(LinkContext)!;
  const sharing = useContext(SharingContext);
  const invited = sharing && invitedBy(card.address);
  const pn = invited && pnOf(invited.phone);
  return (
    <button
      type="button"
      role="link"
      className="card"
      title={card.address}
      {...(pn && opens('dialog'))}
      onClick={({ currentTarget }) =>
        pn
          ? sharing.onPerson(pn, below(currentTarget), null, invited.text)
          : openLink(card.address, doing)
      }
    >
      {card.thumbnail && <Thumbnail base64={card.thumbnail} />}
      <span className="card-words">
        <strong dir="auto">
          <span className="selectable">{card.title}</span>
        </strong>
        {card.about && (
          <span dir="auto">
            <span className="selectable">{card.about}</span>
          </span>
        )}
        <span className="size">{card.end}</span>
      </span>
    </button>
  );
}

/** What a message carries besides its text, drawn above it. */
export function MessageCard({
  card,
  mentions,
}: {
  card: Card;
  mentions: readonly string[];
}) {
  switch (card.kind) {
    case 'link':
      return <Opens card={card} />;
    case 'place':
      return (
        <>
          <Opens card={card} />
          {card.caption && <Text text={card.caption} mentions={mentions} />}
        </>
      );
    case 'poll':
      return (
        <div className="poll">
          <strong dir="auto">
            <span className="selectable">{card.question}</span>
          </strong>
          <span className="size">
            {card.multiple ? 'Mais de uma resposta' : 'Uma resposta'}
          </span>
          <ul>
            {card.options.map((option, index) => (
              <li key={index} dir="auto">
                <span className="selectable">{option}</span>
              </li>
            ))}
          </ul>
          <span className="size">
            {card.more ? 'Mais opções e votos no celular' : 'Votos no celular'}
          </span>
        </div>
      );
  }
}
