import { Asking } from '../asking/Asking.tsx';

/** Why a chat was not pinned, as WhatsApp says it. Nothing was unpinned to make room. */
export const Full = ({
  said,
  onClose,
}: {
  /** Names the account when there are others. */
  said: (text: string) => string;
  onClose: () => void;
}) => (
  <Asking
    title={said('Você pode fixar até 3 conversas')}
    cancel="OK"
    careful
    onClose={onClose}
  />
);
