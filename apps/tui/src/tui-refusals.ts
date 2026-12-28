import { CommandError } from '../../../src/errors.js';

/** Runtime answers that prove nothing was sent. */
export const refused = new Set([
  'INVALID_ARGUMENT',
  'KEY_CONFLICT',
  'PRECONDITION_FAILED',
  'ACCOUNT_MISMATCH',
  'NOT_RUNNING',
]);

export const separated = 'Os dois endereços desta pessoa se separaram.';
export const mayBeForEither = `${separated} Confira o rascunho antes de enviar.`;

/** Why the runtime refused, for the owner. Refusals change nothing. */
export const refusals: Record<string, string> = {
  'newer-incoming': 'chegou mensagem nova. Leia antes de tentar de novo.',
  'unavailable-incoming':
    'uma mensagem recebida ainda está sem conteúdo. Espere ela chegar.',
  'incomplete-message-key':
    'falta o autor de uma mensagem recente. Faça no celular.',
  'no-timestamped-message':
    'nenhuma mensagem com data foi guardada. Faça no celular.',
  'connection-not-open': 'sem conexão com o WhatsApp.',
  'mapping-conflict': 'o número desta conversa está em conflito.',
  'recipient-not-allowed': 'este runtime não pode mexer nesta conversa.',
  'recipient-not-observed': 'o runtime ainda não conhece esta conversa.',
  NOT_RUNNING: 'o runtime não está rodando.',
  ACCOUNT_MISMATCH: 'o número conectado aqui não é o esperado.',
};
export const refusal = (error: CommandError): string =>
  refusals[String(error.details?.reason)] ??
  refusals[error.code] ??
  error.message;

const reactionRefusals: Record<string, string> = {
  'target-not-reactable': 'esta mensagem não aceita reação.',
  'incomplete-message-key':
    'falta o autor desta mensagem do grupo. Faça no celular.',
  'cross-domain-route':
    'a conversa mudou de endereço no WhatsApp, e ninguém veria uma reação a esta mensagem antiga. Faça no celular.',
  'recipient-not-observed':
    'só dá para reagir aqui depois que a pessoa responder. Faça no celular.',
  'community-announcement-group':
    'o grupo de avisos da comunidade não aceita reações daqui. Faça no celular.',
  'group-not-verified':
    'não deu para verificar este grupo no WhatsApp. Tente mais tarde.',
};
/** Always in Portuguese: a reason this program does not know has its own text. */
export function reactionRefusal(error: CommandError): string {
  const reason = error.details?.reason;
  if (error.details?.storedIn)
    return 'esta mensagem está guardada no outro endereço desta pessoa. Abra a conversa de novo.';
  // What a runtime older than the command answers.
  if (error.code === 'INVALID_ARGUMENT' && error.message === 'Unknown command')
    return 'o runtime desta conta é antigo e ainda não sabe reagir. Atualize-o.';
  return (
    reactionRefusals[String(reason)] ??
    refusals[String(reason)] ??
    refusals[error.code] ??
    (error.code === 'PRECONDITION_FAILED' && !reason
      ? 'o runtime não tem mais esta mensagem, ou ela foi apagada.'
      : 'o runtime recusou esta reação.')
  );
}
