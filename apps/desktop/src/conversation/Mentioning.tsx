import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, RefObject } from 'react';
import type { AccountView } from '../accounts.ts';
import { write } from '../emoji/write.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { everyone } from '../list/text.ts';
import { useGroup } from '../panel/Group.tsx';
import {
  endingAt,
  mentionable,
  offered,
  parts,
  typedAt,
  wholeGroup,
} from './mentions.ts';
import type { Mention, Words } from './mentions.ts';
import { useSuggested, useTyped } from './suggesting.tsx';
import { PeopleContext } from './Text.tsx';
import './mentioning.css';

const none: ReturnType<typeof offered> = { found: [], first: 0 };
/** Who is in a group is asked again after this long, at the next `@`. */
const staleAfter = 60_000;

/** The people of the group that `@` and some letters find, to put over the text box. */
export function useMentioning(
  box: RefObject<HTMLTextAreaElement | null>,
  words: Words,
  account: AccountView,
  jid: string,
  /** What the box holds now, which can be not drawn yet, and where a new mention goes. */
  { latest, mention }: { latest: () => Words; mention: (one: Mention) => void },
  /** WhatsApp has no mention of everyone in an edit. */
  { withEveryone = true } = {},
) {
  const names = useContext(PeopleContext)!;
  const isGroup = jid.endsWith('@g.us');
  const [needed, setNeeded] = useState(false);
  const askedAt = useRef(0);
  const { group, failed, again } = useGroup(account, jid, needed);
  const { typed, look, close, dismiss } = useTyped(
    box,
    words.text,
    '@',
    (text, caret) =>
      isGroup ? typedAt({ text, mentions: latest().mentions }, caret) : null,
    () => {
      const now = Date.now();
      if (needed && !failed && now - askedAt.current < staleAfter) return;
      askedAt.current = now;
      if (needed) again();
      else setNeeded(true);
    },
  );
  const people = useMemo(() => mentionable(group), [group]);
  const query = typed?.query;
  const whole = useMemo(
    () => (withEveryone ? wholeGroup(group) : null),
    [group, withEveryone],
  );
  const { found, first } = useMemo(
    () => (query === undefined ? none : offered(people, whole, query)),
    [people, whole, query],
  );
  const suggested = useSuggested({
    typed,
    found,
    first,
    id: 'mentionable',
    label: 'Mencionar',
    className: 'mentionable',
    keyOf: ({ jid }) => jid,
    draw: ({ jid, name, detail }) => (
      <>
        {jid === everyone ? (
          <span className="avatar" aria-hidden="true">
            <Icon name="group" />
          </span>
        ) : (
          <Avatar account={account.account} jid={jid} name={name} />
        )}
        <bdi>{name}</bdi>
        {detail && <small>{detail}</small>}
      </>
    ),
    choose: ({ jid: person, name }, [from, to]) => {
      const said = `@${name}`;
      write(box.current!, `${said} `, [from, to]);
      mention({ at: from, said, jid: person });
      if (person !== everyone) names.introduce(person, name);
      close();
    },
    dismiss,
  });
  return {
    ...suggested,
    look,
    close,
    /** A Backspace right after a mention takes all of it: it chooses the name for the key. */
    grasp({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): void {
      const { selectionStart: caret, selectionEnd } = box.current!;
      if (key !== 'Backspace' || ctrlKey || metaKey || altKey) return;
      const whole = caret === selectionEnd && endingAt(words.mentions, caret);
      if (whole) box.current!.setSelectionRange(...whole);
    },
  };
}

/** Where the last change of a text box ended. After an undo its caret does not say. */
export function changeEnd({
  target,
  nativeEvent,
}: ChangeEvent<HTMLTextAreaElement>): number | null {
  const { inputType } = nativeEvent as InputEvent;
  return inputType?.startsWith('history') ? null : target.selectionEnd;
}

/** Paints, behind the text of the box beside it, who it mentions. */
export function Marks({ words }: { words: Words }) {
  const marks = useRef<HTMLDivElement>(null);
  // A long text moves in the box, and they go with it.
  useLayoutEffect(() => {
    const own = marks.current!;
    // As the chat opens again, the refs of what comes after this are still to be given.
    const text = own.parentElement!.querySelector('textarea')!;
    const follow = () => {
      own.scrollTop = text.scrollTop;
    };
    follow();
    text.addEventListener('scroll', follow);
    return () => text.removeEventListener('scroll', follow);
  }, [words]);
  return (
    <div ref={marks} className="mentioned" dir="auto" aria-hidden="true">
      {parts(words).map(({ text, mention }, index) =>
        mention ? <mark key={index}>{text}</mark> : text,
      )}
      {'\n'}
    </div>
  );
}
