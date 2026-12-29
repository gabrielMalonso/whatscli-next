import type { MouseEvent } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import { clock, whenLabel } from '../conversation/message.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Spans } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { rich, saidWithNames, unnamed } from '../list/text.ts';
import { tinted } from '../tint.tsx';
import type { Desk } from './desk.ts';
import { dayOf } from './fields.ts';
import type { Field, Reason } from './fields.ts';
import type { Act } from './journal.ts';
import { isMessage, markOf } from './told.ts';
import type { Told } from './told.ts';

/** With more messages than `most`, only the last `left` show. */
const most = 3;
const left = 2;
/** Of a message longer than the lines that show. */
const longest = 600;

/** The ticks of a message, as in the conversation, or that nobody knows what became of it. */
function Proof({ told, doubt }: { told: Told; doubt: boolean }) {
  const [name, label, tone]: [IconName, string, string?] = doubt
    ? [
        'alert',
        told.proof === 'kept' ? 'Não enviada' : 'Não confirmada',
        'waiting',
      ]
    : told.proof === 'read'
      ? ['delivered', 'Lida', 'read']
      : told.proof === 'delivered'
        ? ['delivered', 'Entregue']
        : told.proof === 'accepted'
          ? ['sent', 'Enviada']
          : ['clock', 'Enviando'];
  return <Icon name={name} label={label} {...(tone && { tone })} />;
}

function Bubble({
  act,
  desk,
  onOpen,
}: {
  act: Act;
  desk: Desk;
  onOpen: () => void;
}) {
  const told = desk.toldOf(act);
  const doubt = desk.isInDoubt(act);
  const text =
    told && saidWithNames(told.text, told.mentions, desk.people.mentioned);
  return (
    <button
      type="button"
      className={doubt ? 'bubble doubt' : 'bubble'}
      onClick={onOpen}
    >
      {told?.icon && <Icon name={told.icon} />}
      <span className="wrote" dir="auto">
        {text ? (
          <Spans spans={rich(text.slice(0, longest))} />
        ) : (
          <span className="unknown">
            {told === undefined ? '…' : 'Mensagem'}
          </span>
        )}
      </span>
      <span className="meta">
        <time>{clock(act.at / 1000)}</time>
        {told && <Proof told={told} doubt={doubt} />}
      </span>
    </button>
  );
}

/** What was done besides writing, each once: only its icon, with its name. */
function Marks({ acts, desk }: { acts: readonly Act[]; desk: Desk }) {
  const marks = new Map<
    string,
    { icon: IconName; emoji: string | null; count: number; doubt: boolean }
  >();
  for (const act of acts) {
    const told = desk.toldOf(act);
    const doubt = desk.isInDoubt(act);
    const emoji = told?.emoji ?? null;
    const [icon, name] = markOf(act.kind, emoji ? true : told?.value);
    const label = `${name}${emoji ? ` com ${emoji}` : ''}${doubt ? ', sem confirmação' : ''}`;
    const count = (marks.get(label)?.count ?? 0) + 1;
    marks.set(label, { icon, emoji, count, doubt });
  }
  return [...marks].map(([name, { icon, emoji, count, doubt }]) => {
    const label = count > 1 ? `${name}, ${count} vezes` : name;
    return (
      <span
        key={name}
        className={doubt ? 'mark-done doubt' : 'mark-done'}
        role="img"
        aria-label={label}
        title={label}
      >
        {emoji ?? <Icon name={icon} />}
      </span>
    );
  });
}

const reasons: Record<Reason, [IconName, string]> = {
  unconfirmed: ['alert', 'Não confirmada'],
  answered: ['reply', 'Respondeu'],
};

/** What agents did in one conversation. A click on a message opens it there. */
export function Card({
  field,
  why,
  desk,
  part,
  several,
  dated,
  now,
  unfolded,
  onUnfold,
  onOpen,
}: {
  field: Field;
  why: readonly Reason[];
  desk: Desk;
  part: Named;
  /** With more than one account, each field says whose it is. */
  several: boolean;
  /** It is not under the title of its day, so it says which one it was. */
  dated: boolean;
  now: Date;
  unfolded: boolean;
  onUnfold: () => void;
  onOpen: (act: Act | null) => void;
}) {
  const { jid, messages, at } = field;
  const name = desk.nameOf(jid);
  const all = unfolded || messages.length <= most;
  const marks = field.acts.filter((act) => !isMessage(act));
  const openLast = () => onOpen(messages.at(-1) ?? null);
  const onCard = ({ target }: MouseEvent) => {
    if (jid && target instanceof Element && !target.closest('button'))
      openLast();
  };
  return (
    <article {...tinted(part.color, 'did')} onClick={onCard}>
      {jid ? (
        <Avatar
          account={field.account}
          jid={jid}
          name={name === unnamed(jid) || name === '…' ? null : name}
        />
      ) : (
        <span className="avatar" aria-hidden="true">
          <Icon name="sticker" />
        </span>
      )}
      <div className="of-it">
        <h3>
          {jid ? (
            <button type="button" className="name" onClick={openLast}>
              <bdi>{name}</bdi>
            </button>
          ) : (
            <span className="name">{name}</span>
          )}
          {why.map((reason) => (
            <span key={reason} className="why" title={reasons[reason][1]}>
              <Icon name={reasons[reason][0]} />
              <span>{reasons[reason][1]}</span>
            </span>
          ))}
          <time>
            {dated && dayOf(at) !== dayOf(now.getTime())
              ? whenLabel(at, now)
              : clock(at / 1000)}
          </time>
        </h3>
        {!all && (
          <button type="button" className="before" onClick={onUnfold}>
            +{messages.length - left} antes
          </button>
        )}
        {messages.length > 0 && (
          <div className="stack">
            {(all ? messages : messages.slice(-left)).map((act) => (
              <Bubble
                key={act.key}
                act={act}
                desk={desk}
                onOpen={() => onOpen(act)}
              />
            ))}
          </div>
        )}
        {(marks.length > 0 || several) && (
          <div className="foot">
            {several && <Whose part={part} />}
            <Marks acts={marks} desk={desk} />
          </div>
        )}
      </div>
    </article>
  );
}
