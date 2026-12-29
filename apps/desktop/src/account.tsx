import type { AccountView } from './accounts.ts';
import type { Doing } from './actions/doing.ts';
import type { Marking } from './actions/marking.ts';
import type { Color } from './bridge.ts';
import type { Writing } from './conversation/writing.ts';
import type { Forwarding } from './forward/forwarding.ts';
import type { Mutes } from './muting/mutes.ts';
import type { Snoozes } from './snoozing/snoozes.ts';
import type { Shipping } from './sending/shipping.ts';
import type { IconName } from './list/icons.tsx';
import type { ListModel } from './list/model.ts';
import { formatPhone, initials } from './list/text.ts';
import { tinted } from './tint.tsx';

/** An account and what belongs only to it. Everything done to its chats goes through here. */
export type Part = {
  account: AccountView;
  color: Color;
  /** Its name in a sentence, with its number when another account has the same one. */
  called: string;
  model: ListModel;
  writing: Writing;
  shipping: Shipping;
  doing: Doing;
  marking: Marking;
  forwarding: Forwarding;
  /** Of every account: each chat is asked with its own. */
  mutes: Mutes;
  snoozes: Snoozes;
};

/** What it takes to say which account it is. */
export type Named = Pick<Part, 'account' | 'color' | 'called'>;

/** Whose a row or chat is. In a list of one account they do not say it. */
export const partOf = (
  parts: readonly Part[],
  item: { account?: string } | null,
): Part | undefined =>
  parts.length === 1
    ? parts[0]
    : parts.find(({ account }) => account.account === item?.account);

/** The state in words, its tone in app.css, and what tells it from a connected one without color. */
export function describe({
  status,
  online,
}: AccountView): [label: string, tone: string, sign?: IconName] {
  switch (status) {
    case 'connecting':
      return ['Conectando', 'waiting', 'clock'];
    case 'connected':
      // The runtime answers, but its own connection is not open.
      return online
        ? ['Conectada', 'good']
        : ['Sem WhatsApp', 'waiting', 'alert'];
    case 'offline':
      return ['Desconectada', 'bad', 'close'];
    case 'wrong-account':
      return ['Conta errada', 'bad', 'blocked'];
    case 'inactive':
      return ['Desativada', 'off'];
  }
}

export const initialsOf = ({ name, account }: AccountView): string =>
  initials(name) || account.slice(-2);

/** Which account something is from: its initials, its name and, to write, its number. */
export function Whose({
  part: { account, color, called },
  number = false,
}: {
  part: Named;
  number?: boolean;
}) {
  return (
    <span className="whose">
      <span {...tinted(color, 'tile')} aria-hidden="true">
        {initialsOf(account)}
      </span>
      <bdi title={account.name}>{account.name}</bdi>
      {(number || called !== account.name) && (
        <span className="whose-number">
          {formatPhone(`+${account.account}`)}
        </span>
      )}
    </span>
  );
}
