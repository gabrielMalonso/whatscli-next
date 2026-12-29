import { useContext } from 'react';
import { Thumbnail } from '../media/scene.tsx';
import type { Card } from './card.ts';
import { openLink } from './link.ts';
import { LinkContext, Text } from './Text.tsx';
import './card.css';

/** The page or the map opens in the browser, only on a click. */
function Opens({
  card,
  end,
}: {
  card: Exclude<Card, { kind: 'poll' }>;
  /** Where the click goes. */
  end: string;
}) {
  const doing = useContext(LinkContext)!;
  return (
    <button
      type="button"
      role="link"
      className="card"
      title={card.address}
      onClick={() => openLink(card.address, doing)}
    >
      {card.thumbnail && <Thumbnail base64={card.thumbnail} />}
      <span className="card-words">
        <strong dir="auto">{card.title}</strong>
        {card.about && <span dir="auto">{card.about}</span>}
        <span className="size">{end}</span>
      </span>
    </button>
  );
}

/** What a message carries besides its text, drawn above it. */
export function MessageCard({ card }: { card: Card }) {
  switch (card.kind) {
    case 'link':
      return <Opens card={card} end={card.site} />;
    case 'place':
      return (
        <>
          <Opens
            card={card}
            end={
              card.live
                ? 'Um ponto do caminho · Abrir no Google Maps'
                : 'Abrir no Google Maps'
            }
          />
          {card.caption && <Text text={card.caption} mentions={[]} />}
        </>
      );
    case 'poll':
      return (
        <div className="poll">
          <strong dir="auto">{card.question}</strong>
          <span className="size">
            {card.multiple ? 'Mais de uma resposta' : 'Uma resposta'}
          </span>
          <ul>
            {card.options.map((option, index) => (
              <li key={index} dir="auto">
                {option}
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
