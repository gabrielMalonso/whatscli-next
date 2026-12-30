import { describe } from '../account.tsx';
import type { Part } from '../account.tsx';

/** Which accounts can be late or not here at all. The others go on. */
export function Missing({ parts }: { parts: readonly Part[] }) {
  const missing = parts.filter(({ account }) => !account.online);
  if (!missing.length) return null;
  const [{ account }] = missing as [Part];
  return (
    <p className="notice" role="status">
      {parts.length > 1
        ? `${missing
            .map(({ account, called }) => `${called}: ${describe(account)[0]}.`)
            .join(
              ' ',
            )} Pode faltar conversa ${missing.length > 1 ? 'dessas contas' : 'dessa conta'}, e os números podem estar incompletos.`
        : `${
            account.status === 'connected'
              ? 'Este runtime está sem conexão com o WhatsApp.'
              : 'Conta desconectada. A conversa aberta mostra o motivo.'
          } As conversas podem estar atrasadas.`}
    </p>
  );
}
