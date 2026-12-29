import { useEffect, useState } from 'react';
import type { AccountView } from '../accounts.ts';
import type { History } from '../conversation/history.ts';
import type { People } from '../conversation/people.ts';
import { Icon } from '../list/icons.tsx';
import { listTime } from '../list/text.ts';
import { Paper } from '../media/Card.tsx';
import { SharedScene } from '../media/Media.tsx';
import { authorOf } from './Frame.tsx';
import { Still, sharedName } from './Shared.tsx';
import { linksOf } from './shared.ts';
import type { SharedKind } from './shared.ts';
import { useShared } from './sharing.ts';

/** How long those that were found wait for the others, to show together. */
const patience = 400;

/** The newest of what was sent in a chat, by kind. Each card leads to all of its kind. */
export function Cards({
  account,
  people,
  jid,
  title,
  history,
  shown,
  onKind,
  onOpen,
}: {
  account: AccountView;
  people: People;
  jid: string;
  title: string;
  history: History;
  shown: boolean;
  onKind: (kind: SharedKind) => void;
  /** Goes to a message of this conversation. */
  onOpen: (messageId: string) => void;
}) {
  const media = useShared(account, jid, history, 'media', 4);
  const documents = useShared(account, jid, history, 'documents', 3);
  const links = useShared(account, jid, history, 'links', 1);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), patience);
    return () => clearTimeout(timer);
  }, []);
  const all = [media, documents, links];
  const waits = all.some(
    ({ found, state }) => !found.length && state === 'reading',
  );
  if (waits && !late) return null;
  if (!all.some(({ found }) => found.length))
    // Nobody knows yet, or could say. The page tells why.
    return (
      all.some(({ state }) => state !== 'done') && (
        <button type="button" className="box" onClick={() => onKind('media')}>
          <span className="foot">
            {sharedName} <Icon name="forward" />
          </span>
        </button>
      )
    );
  // The square is full, with four or with one.
  const stills = media.found.slice(0, media.found.length < 4 ? 1 : 4);
  const papers = documents.found.slice(0, 3).reverse();
  const [link] = links.found.flatMap(linksOf);
  const now = new Date();
  return (
    <>
      {stills.length > 0 && (
        <SharedScene
          account={account.account}
          history={history}
          connected={media.connected}
          shown={shown}
          messages={media.messages}
          onGo={onOpen}
        >
          <div className="box half media">
            <div className={stills.length > 1 ? 'stills four' : 'stills one'}>
              {stills.map((message) => (
                <Still
                  key={message.key}
                  message={message}
                  from={`${authorOf(message, people, title)}, ${listTime(message.timestamp, now)}`}
                />
              ))}
            </div>
            {/* All of the card, but the photos. */}
            <button
              type="button"
              className="foot"
              onClick={() => onKind('media')}
            >
              Mídia <Icon name="forward" />
            </button>
          </div>
        </SharedScene>
      )}
      {papers.length > 0 && (
        <button
          type="button"
          className="box half"
          onClick={() => onKind('documents')}
        >
          {/* The newest over the others. */}
          <span className="papers" aria-hidden="true">
            {papers.map(({ key, media }) => (
              <span key={key}>
                <Paper media={media!} />
              </span>
            ))}
          </span>
          <span className="foot">
            Documentos <Icon name="forward" />
          </span>
        </button>
      )}
      {link !== undefined && (
        <button
          type="button"
          className="box half"
          onClick={() => onKind('links')}
        >
          <span className="site" dir="ltr">
            {new URL(link).hostname.replace(/^www\./, '')}
          </span>
          <span className="foot">
            Links <Icon name="forward" />
          </span>
        </button>
      )}
    </>
  );
}
