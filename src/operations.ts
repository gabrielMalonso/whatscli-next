import { generateMessageIDV2, proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { isPn, recipientJid } from './identity.js';
import type { Operation, RequestRecord, Store } from './store.js';
import { isSendOperation } from './store.js';
import { unprovenRoute } from './send-route.js';
import type { SendRoute } from './send-route.js';
import { CommandError } from './errors.js';
import { neverWritten } from './not-sent.js';
import { isSameContact } from './saved-contacts.js';
import { NotSentError } from './send-media.js';
import type { Mentioned } from './mentions.js';
import { sameSelector } from './quoted-text.js';
import type { QuoteSnapshot } from './quoted-text.js';
import type { ReactionTarget } from './reaction.js';

const sameMentions = (a: Mentioned, b: Mentioned): boolean =>
  JSON.stringify(a.mentions) === JSON.stringify(b.mentions) &&
  a.mentionsEveryone === b.mentionsEveryone;

function sameOperation(prior: Operation, operation: Operation): boolean {
  if (prior.jid !== operation.jid) return false;
  switch (prior.kind) {
    case 'send':
      return (
        operation.kind === 'send' &&
        prior.text === operation.text &&
        sameMentions(prior, operation) &&
        sameSelector(prior.quote, operation.quote)
      );
    case 'react':
      return (
        operation.kind === 'react' &&
        sameSelector(prior.target, operation.target) &&
        ('emoji' in prior ? prior.emoji : null) ===
          ('emoji' in operation ? operation.emoji : null)
      );
    case 'delete':
      return (
        operation.kind === 'delete' &&
        prior.for === operation.for &&
        sameSelector(prior.target, operation.target)
      );
    // Its time is read once, when the key is new, and so are its mentions when nobody names them.
    case 'edit':
      return (
        operation.kind === 'edit' &&
        prior.text === operation.text &&
        (!operation.mentions || sameMentions(prior, operation)) &&
        sameSelector(prior.target, operation.target)
      );
    case 'pin':
      return operation.kind === 'pin' && prior.value === operation.value;
    case 'pin-message':
      return (
        operation.kind === 'pin-message' &&
        prior.value === operation.value &&
        prior.duration === operation.duration &&
        sameSelector(prior.target, operation.target)
      );
    case 'save-contact':
      return (
        operation.kind === 'save-contact' &&
        prior.firstName === operation.firstName &&
        prior.lastName === operation.lastName &&
        prior.onPhone === operation.onPhone &&
        isSameContact(prior.was, operation.was)
      );
    case 'star':
      return (
        operation.kind === 'star' &&
        prior.value === operation.value &&
        sameSelector(prior.target, operation.target)
      );
    // The sticker of a message is found once, when the key is new.
    case 'favorite-sticker':
      return (
        operation.kind === 'favorite-sticker' &&
        prior.value === operation.value &&
        sameSelector(prior.target, operation.target) &&
        (prior.target !== undefined || prior.sha256 === operation.sha256)
      );
    case 'delete-for-me':
      return (
        operation.kind === 'delete-for-me' &&
        sameSelector(prior.target, operation.target)
      );
    // The original byte snapshot remains authoritative even if the path changes later.
    case 'send-file':
      return (
        operation.kind === 'send-file' &&
        prior.path === operation.path &&
        prior.mime === operation.mime &&
        prior.caption === operation.caption
      );
    case 'send-media':
      return (
        operation.kind === 'send-media' &&
        prior.media === operation.media &&
        prior.mime === operation.mime &&
        prior.caption === operation.caption &&
        prior.path === operation.path &&
        // A path stands for what it had when the key was new, as in send-file. The hash tells the size.
        (prior.path !== undefined || prior.sha256 === operation.sha256) &&
        prior.fileName === operation.fileName &&
        prior.gif === operation.gif &&
        prior.voice === operation.voice &&
        prior.withoutSound === operation.withoutSound &&
        sameMentions(prior, operation) &&
        sameSelector(prior.quote, operation.quote)
      );
    // What is taken from the source is read once, when the key is new.
    case 'forward':
      return (
        operation.kind === 'forward' &&
        prior.source.jid === operation.source.jid &&
        sameSelector(prior.source, operation.source)
      );
    case 'call':
      return operation.kind === 'call';
    case 'send-contact':
      return (
        operation.kind === 'send-contact' &&
        prior.name === operation.name &&
        prior.phone === operation.phone &&
        prior.vcard === operation.vcard
      );
    case 'archive':
    case 'mark-read':
      // The guard is part of the intent: a replay naming another latest
      // incoming message describes a different decision, not a retry.
      return (
        operation.kind === prior.kind &&
        prior.value === operation.value &&
        prior.ifLatestIncoming === operation.ifLatestIncoming &&
        prior.allowUnavailable === operation.allowUnavailable
      );
  }
}

/** The strongest evidence about a sent message, as the status of its row. */
function observedStatus({
  acceptance,
  delivery,
  read,
  errorObserved,
}: RequestRecord) {
  const { ERROR, SERVER_ACK, DELIVERY_ACK, READ } = proto.WebMessageInfo.Status;
  if (read === 'read') return { status: READ };
  if (delivery === 'delivered') return { status: DELIVERY_ACK };
  if (acceptance === 'server-ack') return { status: SERVER_ACK };
  return errorObserved ? { status: ERROR } : {};
}

/** What a key already did, or nothing for a new one. A key never changes what it asks for. */
export function recorded(
  store: Store,
  key: string,
  operation: Operation,
): RequestRecord | undefined {
  // A sticker taken by its hash is of no chat.
  if (operation.jid !== undefined) recipientJid(operation.jid);
  if (!key || key.length > 200)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'A nonempty idempotency key (up to 200 characters) is required',
    );
  const previous = store.request(key);
  if (previous && !sameOperation(previous.operation, operation))
    throw new CommandError(
      'KEY_CONFLICT',
      'Idempotency key already used with different arguments',
    );
  return previous;
}

/** Of an intent that nothing answered yet. */
export const unanswered = {
  attempt: 'uncertain',
  acceptance: 'unknown',
  delivery: 'unknown',
  read: 'unknown',
  errorObserved: false,
} as const;

/** Commits the intent, before anything is sent, with what `also` writes around it. */
export function saveIntent(
  store: Store,
  record: RequestRecord,
  also?: { before: () => void; after: () => void },
): void {
  const { key, operation, patchJid, messageId } = record;
  try {
    store.transaction(() => {
      also?.before();
      store.saveRequest(record);
      store.invalidateChatState(key, operation, patchJid);
      also?.after();
      store.event('operation-attempt', {
        key,
        kind: operation.kind,
        // The journal does not say who is called (docs/internals/calls.md).
        ...(operation.kind === 'call' ? {} : { jid: operation.jid }),
        messageId,
      });
    });
  } catch (cause) {
    throw new CommandError(
      'LOCAL_STATE',
      'Local operation intent could not be persisted; inspect the original idempotency key',
      { cause },
    );
  }
}

/** A return from the SDK is not a server acknowledgment or a phone-side verification. */
export async function perform(
  store: Store,
  key: string,
  operation: Operation,
  validate: () => void,
  invoke: (
    messageId: string | null,
    destination: string,
    record: RequestRecord,
  ) => Promise<WAMessage | undefined | void>,
  preparation?: {
    pending: Map<string, Promise<void>>;
    route: (jid: string) => Promise<SendRoute>;
    quote?: () => QuoteSnapshot;
    target?: () => ReactionTarget;
    /** The JID a mark patches; the operation keeps the one the caller named. */
    patchJid?: () => string;
    prepare?: () => Promise<Operation>;
    /** What only holds once nothing else is waited for: the intent is saved right after it. */
    finish?: () => Operation;
  },
  observe?: (phase: 'replay' | 'invoke') => void,
): Promise<RequestRecord> {
  const previous = recorded(store, key, operation);
  if (previous) {
    observe?.('replay');
    return previous;
  }
  const pending = preparation?.pending.get(key);
  if (pending) {
    await pending;
    return perform(
      store,
      key,
      operation,
      validate,
      invoke,
      preparation,
      observe,
    );
  }
  let release = () => {};
  if (preparation)
    preparation.pending.set(
      key,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
  let route: SendRoute | undefined;
  let record: RequestRecord;
  try {
    validate();
    if (preparation?.prepare) {
      operation = await preparation.prepare();
      validate();
    }
    const quote = preparation?.quote?.();
    const target = preparation?.target?.();
    const patchJid = preparation?.patchJid?.() ?? operation.jid;
    if (preparation && isSendOperation(operation) && isPn(operation.jid)) {
      route = await preparation.route(operation.jid);
      validate();
      if (
        route.status === 'proven' &&
        store.hasMappingConflict(operation.jid, route.jid)
      ) {
        route = unprovenRoute(
          operation.jid,
          route.observedAt,
          'conflicting-identities',
        );
      }
      // Before the checks below: another LID can also separate the two chats, and the
      // message would then only seem to be missing.
      const cited = quote?.reference.jid ?? target?.jid ?? operation.jid;
      if (cited !== operation.jid && cited !== route.jid)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'The message is stored under the LID of this person, and WhatsApp did not confirm that the number leads to it; nothing was sent',
          { details: { storedIn: cited } },
        );
      if (
        quote &&
        JSON.stringify(preparation.quote?.()) !== JSON.stringify(quote)
      ) {
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Quote changed during route preparation; no send was attempted',
        );
      }
      if (
        target &&
        JSON.stringify(preparation.target?.()) !== JSON.stringify(target)
      )
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Target message changed during route preparation; no send was attempted',
        );
    }
    const destination = route?.jid ?? operation.jid;
    const cited = quote?.reference.jid ?? target?.jid ?? destination;
    if (quote && cited !== destination) {
      // The SDK would emit the original peer JID as a cross-chat context.remoteJid.
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Quote transport route differs from the exact stored conversation; cross-domain quotes are unsupported',
      );
    }
    if (target && isSendOperation(operation) && cited !== destination)
      // Receiving devices look for the target only in the chat the reaction
      // arrives in (sdk-shapes `own-reaction`): under the LID, not the PN.
      throw new CommandError(
        'PRECONDITION_FAILED',
        'WhatsApp routes this phone-number chat to its LID, where devices would not find a message stored under the number; nothing was sent',
        { details: { reason: 'cross-domain-route' } },
      );
    if (preparation?.finish) operation = preparation.finish();
    // Commit before invoking the send. A crash afterward stays uncertain and is never retried.
    record = {
      key,
      operation,
      messageId: isSendOperation(operation) ? generateMessageIDV2() : null,
      ...(route ? { route } : {}),
      ...(quote ? { quote } : {}),
      ...(target ? { target } : {}),
      ...(patchJid !== operation.jid ? { patchJid } : {}),
      ...unanswered,
    };
    saveIntent(store, record);
  } finally {
    preparation?.pending.delete(key);
    release();
  }
  let outcome:
    | { returned: true; message: WAMessage | undefined | void }
    | { returned: false; notSent?: RequestRecord['notSent'] };
  try {
    // Empty for the one change that is of no chat.
    const destination =
      record.route?.jid ?? record.patchJid ?? operation.jid ?? '';
    observe?.('invoke');
    const message = await invoke(record.messageId, destination, record);
    if (
      isSendOperation(operation) &&
      (!message ||
        message.key.id !== record.messageId ||
        message.key.remoteJid !== destination ||
        message.key.fromMe !== true)
    ) {
      throw new Error('SDK did not return the expected message');
    }
    outcome = { returned: true, message };
  } catch (error) {
    outcome = {
      returned: false,
      ...(error instanceof NotSentError
        ? { notSent: error.reason }
        : // Any other change is itself a question to WhatsApp, which may have heard it.
          isSendOperation(operation) && neverWritten(error)
          ? { notSent: 'connection-lost' }
          : {}),
    };
  }
  // Local persistence errors must escape, not become SDK uncertainty. Commit the
  // body, request outcome and journal together, preserving earlier independent receipts.
  try {
    return store.transaction(() => {
      let latest = store.request(key) ?? record;
      // An SDK return is local outgoing evidence, not an independently observed conversation.
      if (outcome.returned && outcome.message)
        store.observeMessage(
          // The server's answer or a receipt can precede the SDK's return, which
          // always says pending. In a group nothing else may come to correct it.
          { ...outcome.message, ...observedStatus(latest) },
          false,
        );
      latest = store.request(key) ?? record;
      if (outcome.returned) latest.attempt = 'sdk-returned';
      else latest.errorObserved = true;
      // Any sign that the message is out there is worth more than this proof.
      if (
        !outcome.returned &&
        outcome.notSent &&
        latest.acceptance === 'unknown' &&
        latest.delivery === 'unknown'
      )
        latest.notSent = outcome.notSent;
      store.saveRequest(latest);
      store.event(
        outcome.returned ? 'operation-sdk-returned' : 'operation-uncertain',
        { key },
      );
      return latest;
    });
  } catch (cause) {
    throw new CommandError(
      'LOCAL_STATE',
      'Local operation completion could not be persisted; inspect the original idempotency key',
      { cause },
    );
  }
}
