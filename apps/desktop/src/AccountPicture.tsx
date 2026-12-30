import { initialsOf } from './account.tsx';
import type { AccountView } from './accounts.ts';
import { usePicture } from './list/Avatar.tsx';
import { ownJid } from './list/pictures.ts';

/**
 * An account's own picture, over the list and in the settings, which say its name: two accounts can
 * have the same one. Until it is here, and when there is none, its initials. It fills the tile,
 * under the count and the state.
 */
export function AccountPicture({ account }: { account: AccountView }) {
  const { box, image } = usePicture(account.account, ownJid(account.account));
  return (
    <span ref={box} className="account-picture">
      {initialsOf(account)}
      {image}
    </span>
  );
}
