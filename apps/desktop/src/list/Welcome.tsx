import { useSyncExternalStore } from 'react';
// The icon of the app, `src-tauri/icons/icon.png`, in the size it has here on a dense screen.
import icon from './icon.png';
import { partOf, Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { unreadIn, unreadInWords } from '../unread.ts';
import type { AllChats } from './all.ts';
import { Avatar } from './Avatar.tsx';
import { Spans } from './Found.tsx';
import { Icon } from './icons.tsx';
import type { ListModel } from './model.ts';
import { listTime } from './text.ts';

/** How many unread chats are offered: a start, not a second list. */
const offered = 3;

/** In place of a conversation, while none is open: the first unread chats of the list. */
export function Welcome({
  parts,
  model,
  onOpen,
}: {
  parts: readonly Part[];
  model: ListModel | AllChats;
  onOpen: () => void;
}) {
  useSyncExternalStore(model.subscribe, model.snapshot);
  const unread = unreadIn(parts.map(({ account }) => account));
  const chats = model.items
    .flatMap((item) => {
      const part = item.type === 'chat' && partOf(parts, item);
      return part &&
        item.chat.unread === true &&
        item.chat.archived !== true &&
        part.snoozes.until(part.account.account, item.chat) === null
        ? [{ key: item.key, chat: item.chat, part }]
        : [];
    })
    .slice(0, offered);
  return (
    <div className="welcome pattern">
      <img
        src={icon}
        alt="Nenhuma conversa aberta"
        title="Nenhuma conversa aberta"
      />
      {unread.count > 0 && <h2>{unreadInWords(unread)}</h2>}
      {chats.length > 0 && (
        <ul>
          {chats.map(({ key, chat, part }) => {
            const line = part.model.previewOf(chat);
            return (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => {
                    model.pick(key);
                    onOpen();
                  }}
                >
                  <Avatar
                    account={part.account.account}
                    jid={chat.jid}
                    name={chat.named ? chat.title : null}
                  />
                  <bdi className="title">{chat.title}</bdi>
                  <time>{listTime(chat.shownAt, part.model.now)}</time>
                  <span className="preview">
                    {line.icon && <Icon name={line.icon} />}
                    <bdi>
                      <Spans spans={line.text} />
                    </bdi>
                  </span>
                  {parts.length > 1 && <Whose part={part} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
