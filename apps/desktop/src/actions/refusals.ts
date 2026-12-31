import { record as fields } from '../json.ts';
import { text as string } from '../list/rows.ts';

// The words below come from the CLI's terminal interface: apps/tui/src/tui-refusals.ts. There it is
// the runtime that does things; here it is the account, for whoever never heard of one.

/** Why nothing was done, for the owner: the runtime's reason, or else the kind of failure. */
export const refusals: Record<string, string> = {
  'newer-incoming': 'chegou mensagem nova. Leia antes de tentar de novo.',
  'state-changed': 'a conversa mudou em outro aparelho.',
  superseded: 'outra mudança veio depois.',
  refused: 'o WhatsApp recusou.',
  expired: 'o WhatsApp não confirmou em 24 horas.',
  'unavailable-incoming':
    'uma mensagem recebida ainda está sem conteúdo. Espere ela chegar.',
  'no-timestamped-message':
    'nenhuma mensagem com data foi guardada. Faça no celular.',
  'connection-not-open': 'sem conexão com o WhatsApp.',
  'mapping-conflict': 'o número desta conversa está em conflito.',
  'recipient-not-allowed': 'esta conta só mexe em uma conversa.',
  'recipient-not-observed': 'a conta ainda não conhece esta conversa.',
  'incomplete-message-key':
    'falta o autor de uma mensagem do grupo. Faça no celular.',
  'target-not-reactable': 'esta mensagem não aceita reação.',
  'cross-domain-route':
    'a conversa mudou de endereço no WhatsApp, e isso não chegaria a esta mensagem antiga. Faça no celular.',
  'not-own-message': 'só dá para fazer isso com o que você enviou.',
  'not-deletable': 'esta mensagem não pode ser apagada daqui.',
  'too-old-to-delete':
    'passou de 2 dias, e ela pode não sumir para as outras pessoas.',
  'not-starrable': 'esta mensagem não pode ser favoritada.',
  'not-pinnable': 'esta mensagem não pode ser fixada.',
  'too-many-pinned-messages':
    'a conversa já tem 4 mensagens fixadas. Desafixe uma antes.',
  'only-admins-can-pin': 'neste grupo, só os administradores fixam mensagens.',
  'not-editable':
    'só dá para editar um texto, ou a legenda de uma foto ou vídeo.',
  'forwarded-message': 'uma mensagem encaminhada não pode ser editada.',
  'same-text': 'a mensagem já tem esse texto.',
  'edited-later':
    'ela foi editada em outro aparelho com um horário à frente do deste. Tente mais tarde.',
  'too-old-to-edit': 'já passaram 15 minutos do envio.',
  'community-announcement-group':
    'o grupo de avisos da comunidade não aceita isso daqui. Faça no celular.',
  'only-admins-mention-everyone':
    'em um grupo deste tamanho, só administradores mencionam todos.',
  'administrator-unknown':
    'não deu para saber se esta conta administra o grupo, e só administradores mencionam todos em um deste tamanho.',
  'mentioned-not-in-group': 'alguém mencionado não está mais no grupo.',
  'group-not-verified':
    'não deu para verificar este grupo no WhatsApp. Tente mais tarde.',
  'not-forwardable': 'esta mensagem não pode ser encaminhada.',
  'sticker-not-kept': 'esta figurinha não está mais guardada aqui.',
  'unsupported-sticker': 'esta figurinha só muda pelo celular.',
  'sticker-link-missing': 'falta o endereço do arquivo dela. Faça no celular.',
  'sound-not-brought': 'o som da figurinha não veio.',
  'sound-unknown': 'ainda não se sabe se a figurinha tem som.',
  'unsupported-sound': 'o WhatsApp não aceita o som da figurinha.',
  STICKERS_OUTDATED:
    'esta conta precisa ser atualizada para enviar figurinhas.',
  SEND_MENTIONS_OUTDATED:
    'esta conta precisa ser atualizada para enviar esta menção.',
  'view-once': 'esta mensagem só pode ser vista uma vez, no celular.',
  'source-changed': 'a mensagem mudou enquanto era preparada.',
  'media-not-brought': 'o arquivo não pôde ser baixado.',
  'media-expired': 'o arquivo não está mais no WhatsApp.',
  'media-unavailable': 'o arquivo não está mais disponível.',
  'media-reupload-timeout': 'o celular não mandou o arquivo a tempo.',
  'media-stalled': 'o arquivo parou de chegar.',
  'media-too-large': 'o arquivo é grande demais.',
  FORWARD_OUTDATED: 'esta conta precisa ser atualizada para encaminhar.',
  SEND_NOT_UPLOADED: 'o arquivo não subiu para o WhatsApp.',
  SEND_NOT_WRITTEN: 'a conexão com o WhatsApp caiu.',
  'archived-chat': 'a conversa está arquivada. Desarquive antes.',
  'runtime-stopping': 'a conta está sendo desligada. Tente quando ela voltar.',
  'too-many-uploads': 'outros arquivos já estão sendo enviados.',
  'upload-incomplete': 'o envio parou no meio.',
  'upload-stalled': 'o envio parou no meio.',
  'upload-mismatch': 'o arquivo não chegou inteiro.',
  'unsupported-media-type': 'este tipo de arquivo não pode ser enviado assim.',
  NOT_CONNECTED: 'esta conta não está conectada.',
  NOT_RUNNING: 'a conta não respondeu. Ela pode estar desligada.',
  ACCOUNT_MISMATCH: 'o número conectado aqui não é o esperado.',
  TIMEOUT: 'a conta demorou demais para aceitar o pedido.',
};

export type Refusal = { code: string; reason: string | null };

/** The refusal in an error of `act`, or null when what was asked may have been done. */
export function refusalOf(error: unknown): Refusal | null {
  const failure = fields(error);
  return failure?.sent === 'no'
    ? { code: string(failure.code) ?? '', reason: string(failure.reason) }
    : null;
}

/** The same, of what the runtime recorded: it can prove only later that nothing left. */
export function unsentOf(
  record: Record<string, unknown> | null,
): Refusal | null {
  const code = {
    'upload-failed': 'SEND_NOT_UPLOADED',
    'connection-lost': 'SEND_NOT_WRITTEN',
  }[string(record?.notSent) ?? ''];
  return code === undefined ? null : { code, reason: null };
}

const unreached = new Set([
  'SEND_NOT_WRITTEN',
  'NOT_CONNECTED',
  'NOT_RUNNING',
  'TIMEOUT',
]);
/** Whether only the connection was missing, to WhatsApp or to the runtime. */
export const isUnreached = ({ code, reason }: Refusal): boolean =>
  reason === 'connection-not-open' || (reason === null && unreached.has(code));

export const explain = ({ code, reason }: Refusal, other: string): string =>
  refusals[reason ?? ''] ?? refusals[code] ?? other;

/** What is said when nobody knows whether it was done. */
export const unsure = (verb: string): string =>
  `Sem confirmação ao ${verb}. Confira no celular.`;
