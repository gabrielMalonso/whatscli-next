import { useState } from 'react';
import type { Part } from '../account.tsx';
import { Asking, Times } from '../asking/Asking.tsx';
import type { Lasts } from '../bridge.ts';
import type { ChatRow } from '../list/rows.ts';

const choices: readonly [Lasts, string][] = [
  ['8h', '8 horas'],
  ['1w', '1 semana'],
  ['always', 'Sempre'],
];

/** Asks for how long a chat is muted, and mutes it. */
export function Muting({
  chat,
  part: { account, color, mutes, doing },
  onClose,
}: {
  chat: ChatRow;
  part: Part;
  onClose: () => void;
}) {
  const [lasts, setLasts] = useState<Lasts>('8h');
  return (
    <Asking
      title="Silenciar notificações"
      said="Só neste app"
      color={color}
      answers={
        <button type="submit" className="main">
          Silenciar
        </button>
      }
      onAnswer={(close) => {
        void mutes.set(account.account, chat.jids, lasts, doing);
        close();
      }}
      onClose={onClose}
    >
      <Times options={choices} chosen={lasts} onChoose={setLasts} />
    </Asking>
  );
}
