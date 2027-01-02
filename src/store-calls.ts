import {
  getAllBinaryNodeChildren,
  getBinaryNodeChild,
  jidNormalizedUser,
} from 'baileys';
import type { BinaryNode } from 'baileys';
import { isLid, isPn } from './identity.js';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';
import { decode, encode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoreRecords } from './store-types.js';

/** WhatsApp lets who calls ring for 90 s; after this, a call without an end is not ringing. */
export const RING_LIMIT_MS = 120_000;

type CallDirection = 'incoming' | 'outgoing';
/**
 * - `starting`: the runtime is calling, and nothing says yet that the offer left.
 * - `offered`: it was offered to, or by, this account, and its end did not come.
 * - `ringing`: a device of the other side rings or, of a received call, it can be answered here.
 * - `connecting`: it was answered, by this runtime or to it, and its media does not flow yet.
 * - `active`: its media flows through this runtime.
 * - `answered`: the other side answered a call of another device of this account.
 * - `ended`: it is over for this device.
 * - `unknown`: its end was not seen in time.
 */
type CallState =
  | 'starting'
  | 'offered'
  | 'ringing'
  | 'connecting'
  | 'active'
  | 'answered'
  | 'ended'
  | 'unknown';
/** `declined` is by who was called; `connection-lost` and `failed` are only of calls of this runtime. */
type CallOutcome =
  | 'completed'
  | 'connection-lost'
  | 'failed'
  | 'declined'
  | 'not-answered'
  | 'answered-elsewhere'
  | 'declined-elsewhere'
  | 'unknown';

/** What a client is told of a call. `null` is not known. Times are in milliseconds. */
export type CallView = {
  id: string;
  /** The person, or the group when the offer named it. */
  jid: string | null;
  direction: CallDirection | null;
  group: boolean | null;
  video: boolean | null;
  /** Who started it. */
  caller: string | null;
  /** The number that came with the call: no proof of whose it is. */
  callerPn: string | null;
  state: CallState;
  outcome: CallOutcome | null;
  /** Who ended it; known only of a call made, answered or declined by this runtime. */
  endedBy: 'this-device' | 'other-side' | null;
  startedAt: number | null;
  ringingAt: number | null;
  answeredAt: number | null;
  /** When its media began to flow through this runtime. */
  activeAt: number | null;
  endedAt: number | null;
};

/** What this runtime did with a call, or its engine told. `left` is the offer of `placed-here`. */
type Fact =
  | 'placed-here'
  | 'left'
  | 'ringing'
  | 'answered-here'
  | 'active'
  | 'hung-up'
  | 'declined-here'
  | 'lost'
  | 'failed';

/** What the stanzas of a call said. `over` has no reason of its own, and `unclear` one not known here. */
type Seen =
  | Fact
  | 'offer'
  | 'answered'
  | 'declined'
  | 'answered-elsewhere'
  | 'declined-elsewhere'
  | 'over'
  | 'timeout'
  | 'unclear';

/** The times came after the first calls that were stored. */
type Times = Partial<Pick<CallView, 'ringingAt' | 'answeredAt' | 'activeAt'>>;
type CallRecord = Omit<
  CallView,
  'jid' | 'state' | 'outcome' | 'endedBy' | keyof Times
> & {
  groupJid: string | null;
  /** Who a call of this account was for. */
  peer: string | null;
  /** All that was seen, so that neither repetition nor order changes the outcome. */
  seen: Seen[];
  ringsUntil: number | null;
  /** Nothing more is expected. What still comes counts. */
  settled?: true;
} & Times;

type Source = Pick<StoreRecords, 'statement' | 'transaction' | 'event'> &
  Pick<Contacts, 'halves'>;

const person = (jid: string | undefined): string | null => {
  const user = jidNormalizedUser(jid);
  return isPn(user) || isLid(user) ? user : null;
};

/** With either half of the account missing, a caller under that half could be the account. */
function directionOf(caller: string | null, me: Account): CallDirection | null {
  if (!caller) return null;
  if (ownJids(me).includes(caller)) return 'outgoing';
  return (isLid(caller) ? me?.lid : me?.id) ? 'incoming' : null;
}

function endOf(
  reason: string | undefined,
  direction: CallDirection | null,
  duration?: string,
): Seen {
  // It was answered, and not here.
  if (!reason && direction !== 'outgoing' && Number(duration) > 0)
    return 'unclear';
  switch (reason) {
    case undefined:
    case '':
    case 'group_call_ended':
      return 'over';
    case 'timeout':
      return 'timeout';
    case 'accepted_elsewhere':
      return direction === 'outgoing' ? 'unclear' : 'answered-elsewhere';
    case 'rejected_elsewhere':
      return direction === 'outgoing' ? 'unclear' : 'declined-elsewhere';
    default:
      return 'unclear';
  }
}

/** What one stanza says of its call; nothing for those of its media. */
function seenIn(
  action: BinaryNode,
  direction: CallDirection | null,
  fromOwn: boolean,
  isPlacedHere: boolean,
): Seen[] {
  const { tag, attrs } = action;
  switch (tag) {
    case 'offer':
    case 'offer_notice': {
      // An offer that waited at the server can say that its call is over.
      if (attrs.is_call_ended !== '1') return ['offer'];
      const hint = getBinaryNodeChild(action, 'terminate_hint');
      const { terminate_reason: reason } = (hint ?? { attrs }).attrs;
      return ['offer', endOf(reason, direction)];
    }
    case 'terminate':
      return [endOf(attrs.reason, direction, attrs.duration)];
    case 'preaccept':
      return isPlacedHere && !fromOwn ? ['ringing'] : [];
    case 'accept':
    case 'reject': {
      // With a reason, one device cannot take the call, and the others still ring.
      if (tag === 'reject' && attrs.reason && !fromOwn) return [];
      const answer = tag === 'accept' ? 'answered' : 'declined';
      if (direction === 'outgoing' && !fromOwn) return [answer];
      return direction === 'incoming' && fromOwn ? [`${answer}-elsewhere`] : [];
    }
    default:
      return [];
  }
}

type Known = Pick<CallRecord, 'seen' | 'group' | 'direction' | 'settled'>;

function outcomeOf({
  seen,
  group,
  direction,
  settled,
}: Known): CallOutcome | null {
  const has = (one: Seen) => seen.includes(one);
  if (has('lost')) return 'connection-lost';
  if (has('failed')) return 'failed';
  if (has('declined-here')) return 'declined';
  if (has('answered-elsewhere')) return 'answered-elsewhere';
  if (has('declined-elsewhere')) return 'declined-elsewhere';
  // One member of a group declines only for itself.
  if (has('declined') && !has('answered') && !group) return 'declined';
  const isPlacedHere = has('placed-here');
  const isOver = has('hung-up') || has('over') || has('timeout');
  if (has('answered-here') || (isPlacedHere && has('answered')))
    return isOver || has('unclear') ? 'completed' : settled ? 'unknown' : null;
  if (has('hung-up')) return 'not-answered';
  if (has('unclear')) return 'unknown';
  if (isOver) {
    if (has('answered')) return 'completed';
    // The answer to a call of another device of the account may not come here.
    const isWhole =
      has('offer') &&
      (direction !== 'outgoing' || has('timeout') || isPlacedHere);
    return isWhole ? 'not-answered' : 'unknown';
  }
  return settled ? 'unknown' : null;
}

const ENDS: readonly Seen[] = [
  'answered-elsewhere',
  'declined-elsewhere',
  'unclear',
  'over',
  'timeout',
  'hung-up',
  'declined-here',
  'lost',
  'failed',
];

function stateOf(call: Known): CallState {
  const has = (one: Seen) => call.seen.includes(one);
  if (outcomeOf(call) === 'declined' || ENDS.some(has)) return 'ended';
  if (call.settled) return 'unknown';
  if (has('active')) return 'active';
  if (has('answered-here')) return 'connecting';
  if (has('answered')) return has('placed-here') ? 'connecting' : 'answered';
  if (has('ringing')) return 'ringing';
  return has('placed-here') && !has('left') ? 'starting' : 'offered';
}

/** Nobody answered it, and nobody has to have given up. */
const canRing = (call: Known): boolean =>
  ['starting', 'offered', 'ringing'].includes(stateOf(call));

/** It was made or answered here, or rang here. */
const isOfThisRuntime = ({ seen }: Known): boolean =>
  seen.some((one) => ['placed-here', 'ringing', 'answered-here'].includes(one));

function endedBy({ seen }: Known): CallView['endedBy'] {
  const has = (one: Seen) => seen.includes(one);
  if (has('lost') || has('failed')) return null;
  // Nothing of this runtime is written down once the other side ended it.
  if (has('hung-up') || has('declined-here')) return 'this-device';
  const isHere = has('placed-here') || has('answered-here');
  return isHere && (has('over') || has('declined')) ? 'other-side' : null;
}

function viewOf(call: CallRecord): CallView {
  const { direction, group, video, caller, callerPn } = call;
  const state = stateOf(call);
  return {
    id: call.id,
    jid: group
      ? call.groupJid
      : { incoming: caller, outgoing: call.peer, unknown: null }[
          direction ?? 'unknown'
        ],
    direction,
    group,
    video,
    caller,
    callerPn,
    state,
    outcome: outcomeOf(call),
    endedBy: endedBy(call),
    startedAt: call.startedAt,
    ringingAt: call.ringingAt ?? null,
    answeredAt: call.answeredAt ?? null,
    activeAt: call.activeAt ?? null,
    endedAt: state === 'ended' ? call.endedAt : null,
  };
}

/** The same whichever came first. */
const earliest = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? (a ?? b) : Math.min(a, b);
const either = (a: boolean | null, b: boolean | null): boolean | null =>
  a || b ? true : (a ?? b);

/**
 * The calls that WhatsApp told this device of, from the stanzas themselves: the SDK's event hides
 * why a call ended. Nothing of their keys, servers or media is kept. See docs/internals/calls.md.
 */
export class Calls {
  constructor(private readonly store: Source) {}

  /** One `<call>` stanza. Whether it changed what is known. */
  observe(node: BinaryNode, me: Account, now: number): boolean {
    const [action] = getAllBinaryNodeChildren(node);
    const id = action?.attrs['call-id'];
    if (!action || !id) return false;
    const { attrs } = action;
    const before = this.read(id);
    const sender = person(node.attrs.from);
    const fromOwn = sender !== null && ownJids(me).includes(sender);
    const creator = person(attrs['call-creator'] ?? attrs.from);
    if (before?.caller && creator && !this.same(before.caller, creator, me))
      return false;
    const isParty =
      !before ||
      sender === null ||
      fromOwn ||
      [before.caller, before.peer].some(
        (one) => one !== null && this.same(sender, one, me),
      ) ||
      // Nobody else was heard yet: the one that the account called, or the caller.
      (before.peer === null &&
        (before.direction === 'outgoing' || before.caller === null));
    // WhatsApp says who sent a stanza, and the sender who started the call: no one speaks for another.
    const isVouched =
      isParty &&
      (sender === null ||
        fromOwn ||
        (creator !== null && this.same(sender, creator, me)));
    const caller = before?.caller ?? (isVouched ? creator : null);
    const direction = before?.direction ?? directionOf(caller, me);
    if (!isParty && !before.group) return false;
    // Other members of a group call speak for themselves, and not for the account's devices.
    const isHandled = before !== undefined && isOfThisRuntime(before);
    const seen = seenIn(
      action,
      direction,
      fromOwn,
      before?.seen.includes('placed-here') ?? false,
    ).map((one) => (!isParty && one.endsWith('-elsewhere') ? 'unclear' : one));
    if (!seen.length) return false;

    const offered = seen.includes('offer');
    const sentAt = Number(node.attrs.t) * 1000;
    const isLive = !node.attrs.offline;
    // One clock for all of a call of this runtime, or it could end before it began.
    const isDated =
      Number.isSafeInteger(sentAt) && sentAt > 0 && !(isHandled && isLive);
    const at = isDated ? sentAt : isLive ? now : null;
    const groupJid = attrs['group-jid'];
    const info = getBinaryNodeChild(action, 'group_info');
    const isGroup =
      attrs.type === 'group' ||
      groupJid !== undefined ||
      attrs.reason === 'group_call_ended' ||
      (info !== undefined &&
        getAllBinaryNodeChildren(info).some(
          ({ tag }) => tag === 'user' || tag === 'participant',
        ));
    const isVideo =
      attrs.media === 'video' ||
      getBinaryNodeChild(action, 'video') !== undefined;
    const pn = person(attrs.caller_pn);
    // Only the offer says that it is not one.
    const group = either(
      before?.group ?? null,
      isGroup || (offered ? false : null),
    );
    // Not the time of an offer that tells of an end, or of one member who declines.
    const isEnd =
      !offered &&
      seen.some((one) => ENDS.includes(one) || (one === 'declined' && !group));
    const since = (one: Seen) => (seen.includes(one) ? at : null);
    const call: CallRecord = {
      id,
      direction,
      caller,
      callerPn: before?.callerPn ?? (isVouched && pn && isPn(pn) ? pn : null),
      group,
      video: either(before?.video ?? null, offered ? isVideo : null),
      groupJid:
        before?.groupJid ?? (groupJid?.endsWith('@g.us') ? groupJid : null),
      peer: before?.peer ?? (isParty && !fromOwn ? sender : null),
      seen: [...new Set([...(before?.seen ?? []), ...seen])].sort(),
      startedAt: earliest(before?.startedAt ?? null, offered ? at : null),
      ringingAt: earliest(before?.ringingAt ?? null, since('ringing')),
      answeredAt: earliest(before?.answeredAt ?? null, since('answered')),
      activeAt: before?.activeAt ?? null,
      endedAt: earliest(before?.endedAt ?? null, isEnd ? at : null),
      // By this clock while live, as the server's can be another.
      ringsUntil: earliest(
        before?.ringsUntil ?? null,
        offered
          ? (isLive ? now : Math.min(at ?? 0, now)) + RING_LIMIT_MS
          : null,
      ),
      ...(before?.settled ? { settled: true } : {}),
    };
    this.expire(call, now);
    return this.save(call, before, at ?? now);
  }

  /** Told of each call as it changes, before its transaction ends. */
  onChange?: (call: CallView) => void;

  /** Writes down a call that this runtime is about to make: nothing of it left yet. */
  place(id: string, peer: string, me: Account, now: number): void {
    if (this.read(id)) throw new Error('This call is already known');
    const call: CallRecord = {
      id,
      direction: 'outgoing',
      caller: person(me?.lid ?? me?.id),
      callerPn: null,
      group: false,
      video: false,
      groupJid: null,
      peer,
      seen: ['offer', 'placed-here'],
      startedAt: now,
      endedAt: null,
      ringsUntil: now + RING_LIMIT_MS,
    };
    this.store.transaction(() => this.save(call, undefined, now));
  }

  /** Adds what this runtime did or learned. The first end counts, and nothing comes after it. */
  note(
    id: string,
    fact: Fact | 'answered' | 'declined' | 'over',
    now: number,
  ): void {
    const before = this.read(id);
    if (!before || stateOf(before) === 'ended' || before.seen.includes(fact))
      return;
    const call = { ...before, seen: [...before.seen, fact].sort() };
    if (fact === 'ringing') call.ringingAt ??= now;
    if (fact === 'answered-here' || fact === 'answered')
      call.answeredAt ??= now;
    if (fact === 'active') call.activeAt ??= now;
    if (stateOf(call) === 'ended') call.endedAt ??= now;
    this.store.transaction(() => this.save(call, before, now));
  }

  /** It rang here and no longer can: whether it still does elsewhere is not known. */
  giveUp(id: string, now: number): void {
    const before = this.read(id);
    if (before && canRing(before))
      this.store.transaction(() =>
        this.save({ ...before, settled: true }, before, now),
      );
  }

  view(id: string): CallView | undefined {
    const call = this.read(id);
    return call && viewOf(call);
  }

  /**
   * Gives up on the calls that cannot ring any more and, after a restart, on those answered. How
   * long until the next one, or nothing when there is none.
   */
  settle(now: number, restarted = false): number | undefined {
    return this.store.transaction(() => {
      let next: number | undefined;
      for (const { json } of this.store
        .statement('SELECT json FROM calls WHERE open=1')
        .all()) {
        const before = decode<CallRecord>(String(json));
        const call = { ...before };
        // What this runtime had in hand ended with its process.
        if (
          restarted &&
          (call.seen.includes('answered') || isOfThisRuntime(call))
        )
          call.settled = true;
        this.expire(call, now);
        this.save(call, before, now);
        if (canRing(call))
          next = Math.min(next ?? Infinity, call.ringsUntil! - now);
      }
      return next;
    });
  }

  /** The last one first, of everyone or of one person or group. */
  list(limit: number, offset: number, jid?: string): CallView[] {
    const [one, other] = jid === undefined ? [] : this.store.halves(jid);
    return this.store
      .statement(
        `SELECT json FROM calls ${one === undefined ? '' : 'WHERE jid IN ($one,$other)'}
          ORDER BY at DESC,id LIMIT $limit OFFSET $offset`,
      )
      .all({
        limit,
        offset,
        ...(one === undefined ? {} : { one, other: other ?? null }),
      })
      .map(({ json }) => viewOf(decode<CallRecord>(String(json))));
  }

  private read(id: string): CallRecord | undefined {
    const row = this.store
      .statement('SELECT json FROM calls WHERE id=?')
      .get(id);
    return row && decode<CallRecord>(String(row.json));
  }

  private same(one: string, other: string, me: Account): boolean {
    const own = ownJids(me);
    return (
      this.store.halves(one).includes(other) ||
      (own.includes(one) && own.includes(other))
    );
  }

  private expire(call: CallRecord, now: number): void {
    if (canRing(call) && (call.ringsUntil ?? 0) <= now) call.settled = true;
  }

  /** The journal says which call changed, and not with whom it is. */
  private save(
    call: CallRecord,
    before: CallRecord | undefined,
    at: number,
  ): boolean {
    const json = encode(call);
    if (before && encode(before) === json) return false;
    const view = viewOf(call);
    const { id, jid, state, outcome } = view;
    this.store
      .statement(
        `INSERT INTO calls(id,jid,at,open,json) VALUES ($id,$jid,$at,$open,$json)
          ON CONFLICT(id) DO UPDATE SET jid=$jid,at=COALESCE($started,at),open=$open,json=$json`,
      )
      .run({
        id,
        jid,
        at: call.startedAt ?? at,
        started: call.startedAt,
        open: Number(state !== 'ended' && state !== 'unknown'),
        json,
      });
    if (!before || encode(viewOf(before)) !== encode(view)) {
      this.store.event('calls', { id, state, outcome });
      this.onChange?.(view);
    }
    return true;
  }
}
