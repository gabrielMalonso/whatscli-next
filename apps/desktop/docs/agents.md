# The page of the agents

The robot at the foot of the list, beside the settings, opens what agents did in every account. Asked for by the owner on 2026-12-29, who approved a sample and has not reviewed this text yet. The page only shows: nothing is sent, repeated or marked from it. Since 2026-12-30 it is a window over the list and the conversation, as the [settings](settings.md), and no longer takes all of the app (owner, chosen in a sample). Its X, Esc and a click around it close it.

## Who is an agent

Every request in the journal of a runtime has a key, and the app begins its own with `whatscli-desktop-`. The terminal interface, retired on 2027-01-02, began them with `whatscli-tui-`, and what was sent from it is still in the journals. Those are of the person; all others are of agents. The key does not say which agent it was, and nothing says who only read, so the page does not either.

One reader, `src/agents/journal.ts`, goes through the journal once for each account. The page, "Do agente" in the list and the outline of a message in the conversation all come from it.

## What it shows

- **A field for each visit**: what agents did in one conversation without a pause of more than an hour. Both addresses of a person are one conversation, as soon as the runtime tells that they are.
- **Each message in its own balloon**, with its hour and what is known of it, by the same ticks as the conversation. Of more than three, the last two, and "+3 antes" opens the others.
- **A favorite sticker** that an agent changed by its hash is of no conversation: it stands under "Figurinhas", with a heart, and opens nothing.
- **The rest is only an icon**: archived, read, reacted, pinned and so on, with the name for screen readers and under the mouse. The runtime keeps with the request whether it archived or unarchived; until that is read, and in the totals, the name says neither.
- **The day**, along the top: its totals, and a bar for each hour. A click on a bar leaves only that hour, and another brings the page back to where it was. It follows the day being read. The days before come as the page scrolls.
- **Three filters**: everything, only messages, only what needs the person.
- **An account that is off, not connected, or with a runtime that does not say what agents did** is named above the fields, with the reason. What was read from it before stays, unless it was turned off.

A click on a balloon opens the conversation at that message, and one on the rest of the field at the last. A message that never came back from the send is in no conversation: that opens at its end. The chat opens in its own place, beside the list, and an arrow in its head leads back to the same place of the page, until another chat is opened.

What comes shows at once at the top of the page. Further down, nothing that comes or grows above moves what is being read, and no field changes its place.

## What needs the person

"Precisa de você" stands first, each field with one word, and puts an amber dot on the robot:

- **Não confirmada**: a message that WhatsApp refused, that was never sent, or whose fate is unknown for more than a minute, or ten for a file. One that left, and that WhatsApp did not answer yet, keeps the clock. It asks for 7 days, or until the person opens it from here. Nothing sends it again.
- **Respondeu**: the person wrote after the agent, and the chat is still unread. It leaves when the chat is read, anywhere. Groups never ask, as in "Esperando você" of the list. It looks at the 100 newest unread chats of each account.

Both come from who wrote and from the state of the message, never from what it says.

What the person saw is kept in [`preferences.json`](settings.md#where-they-are-kept), because the app is opened many times a day: only the ID that WhatsApp gave to the message and its time, at most 100, each for 7 days. Not the key of the request, because an agent chooses it and can write a name or a number there.

## What it asks of the runtimes

- **Closed**, only what the dot needs: the journal, as it changes; `events` of `server-ack`, once, when more than ten messages of the last 7 days have to be told apart; the `request` of each one that nobody confirmed; and what "Do agente" of the list also reads, to know who wrote last in the unread chats.
- **Open**, the `request`, the chat and the names of the fields on screen or near it, two at a time for each account. A message less than a day old is read again when the account changes, for its ticks.
- The texts stay in memory, and leave when the page closes, but those of the messages that nobody confirmed. Nothing of a message or a name goes to the disk or to a log.

Only the fields near the screen are drawn. The others keep the height they had, so the scroll bar and the place do not jump.

## Where it is

`src/agents`: `journal.ts` reads the journal, `told.ts` says what a request was, `fields.ts` makes the fields, days and hours, `desk.ts` has one account and `agents.ts` all of them. `Page.tsx`, `Card.tsx` and `Day.tsx` draw it, and `steady.ts` keeps in place what is being read. `pnpm fictional` has two orders for it: `1 !agents 60`, for that many visits, and `1 !idle`, for none.
