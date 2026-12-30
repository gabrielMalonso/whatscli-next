import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { AccountView } from '../accounts.ts';
import { write } from '../emoji/write.ts';
import { Avatar } from '../list/Avatar.tsx';
import { useGroup } from '../panel/Group.tsx';
import {
  endingAt,
  findPeople,
  mentionable,
  parts,
  typedAt,
} from './mentions.ts';
import type { Mentionable, Words } from './mentions.ts';
import { useSuggested, useTyped } from './suggesting.tsx';
import { PeopleContext } from './Text.tsx';
import type { Writing } from './writing.ts';
import './mentioning.css';

const none: readonly Mentionable[] = [];
/** Who is in a group is asked again after this long, at the next `@`. */
const staleAfter = 60_000;

/** The people of the group that `@` and some letters find, to put over the text box. */
export function useMentioning(
  box: RefObject<HTMLTextAreaElement | null>,
  words: Words,
  account: AccountView,
  jid: string,
  writing: Writing,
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
    // From the draft, which has already heard of a change that is not drawn yet.
    (text, caret) =>
      isGroup
        ? typedAt({ text, mentions: writing.draft(jid)?.mentions ?? [] }, caret)
        : null,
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
  const found = useMemo(
    () => (query === undefined ? none : findPeople(people, query)),
    [people, query],
  );
  const suggested = useSuggested({
    typed,
    found,
    id: 'mentionable',
    label: 'Mencionar',
    className: 'mentionable',
    keyOf: ({ jid }) => jid,
    draw: ({ jid, name, detail }) => (
      <>
        <Avatar account={account.account} jid={jid} name={name} />
        <bdi>{name}</bdi>
        {detail && <small>{detail}</small>}
      </>
    ),
    choose: ({ jid: person, name }, [from, to]) => {
      const said = `@${name}`;
      write(box.current!, `${said} `, [from, to]);
      writing.mention(jid, { at: from, said, jid: person });
      names.introduce(person, name);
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
      const mention = caret === selectionEnd && endingAt(words.mentions, caret);
      if (mention) box.current!.setSelectionRange(...mention);
    },
  };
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
