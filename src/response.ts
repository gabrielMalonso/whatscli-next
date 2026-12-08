import { object } from './protocol.js';

type OutputMode = 'full' | 'compact';
type FormatOptions = { maxText?: number; omitJid?: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? object(value)
    : undefined;
}

/** Labels drop observation time and source; a label from the row's own JID also drops its jid. */
function compactContactSummary(value: unknown, jid: unknown): unknown {
  const contact = record(value);
  if (!contact || !Array.isArray(contact.labels)) return value;
  return {
    ...contact,
    labels: contact.labels.map((value) => {
      const label = record(value);
      if (!label) return value;
      const result = { ...label };
      delete result.observedAt;
      delete result.source;
      if (label.jid === jid) delete result.jid;
      return result;
    }),
  };
}

function compactContactResult(value: unknown): unknown {
  const result = record(value);
  if (!result) return value;
  return {
    ...result,
    contact: compactContactSummary(result.contact, result.jid),
  };
}

function compactChat(value: unknown, maxText?: number): unknown {
  const chat = record(value);
  if (!chat) return value;
  const result = { ...chat };
  if ('contact' in chat)
    result.contact = compactContactSummary(chat.contact, chat.jid);
  // Activity carries ordering evidence; collapse to scalar timestamp when present.
  delete result.observedAt;
  const activity = record(chat.activity);
  if (activity) {
    delete result.activity;
    if (activity.timestamp !== null && activity.timestamp !== undefined)
      result.activityAt = activity.timestamp;
  }
  if (chat.name === null) delete result.name;
  if (chat.unreadCount === null) delete result.unreadCount;
  const latest = record(chat.latestIncoming);
  if (latest && latest.available === true) {
    const slim = { ...latest };
    delete slim.available;
    result.latestIncoming = slim;
  }
  const last = record(chat.lastMessage);
  if (last) {
    const slim = truncateText({ ...last }, maxText);
    if (
      slim.contentType === 'conversation' ||
      slim.contentType === 'extendedTextMessage'
    )
      delete slim.contentType;
    if (slim.text === null) delete slim.text;
    result.lastMessage = slim;
  }
  const pending = record(chat.pending);
  if (pending && Object.keys(pending).length === 0) delete result.pending;
  return result;
}

function truncateText(
  message: Record<string, unknown>,
  maxText: number | undefined,
): Record<string, unknown> {
  if (maxText === undefined || typeof message.text !== 'string') return message;
  const chars = [...message.text];
  if (chars.length <= maxText) return message;
  return {
    ...message,
    text: chars.slice(0, maxText).join(''),
    textTruncated: true,
  };
}

function compactQuote(
  value: unknown,
  parentJid: unknown,
  maxText: number | undefined,
): unknown {
  const quote = record(value);
  if (!quote) return value;
  const result = truncateText({ ...quote }, maxText);
  const ref = record(quote.reference);
  if (ref) {
    const slimRef = { ...ref };
    if (typeof parentJid === 'string' && slimRef.jid === parentJid)
      delete slimRef.jid;
    if (slimRef.fromMe === null) delete slimRef.fromMe;
    if (slimRef.participant === null) delete slimRef.participant;
    result.reference = slimRef;
  }
  if (result.source === 'embedded') delete result.source;
  if (result.state === 'available') delete result.state;
  if (
    typeof result.text === 'string' &&
    (result.contentType === 'conversation' ||
      result.contentType === 'extendedTextMessage')
  )
    delete result.contentType;
  return result;
}

/** Compact message rows keep every field's type; only documented absent = default fields are omitted. */
function compactMessage(
  value: unknown,
  options?: {
    omitJid?: unknown;
    maxText?: number | undefined;
    incoming?: boolean;
  },
): unknown {
  const message = record(value);
  if (!message) return value;
  const result = truncateText({ ...message }, options?.maxText);
  if (
    options?.omitJid !== undefined &&
    typeof options.omitJid === 'string' &&
    result.jid === options.omitJid
  )
    delete result.jid;
  if (options?.incoming) {
    if (result.fromMe === false) delete result.fromMe;
    if (result.available === true) delete result.available;
  }
  // Plain text contentType is the default when text is present.
  if (
    typeof result.text === 'string' &&
    (result.contentType === 'conversation' ||
      result.contentType === 'extendedTextMessage')
  )
    delete result.contentType;
  // Only these optional fields have an absent = null contract in compact output.
  for (const field of [
    'quote',
    'contacts',
    'media',
    'stubType',
    'status',
    'editOf',
  ]) {
    if (message[field] === null) delete result[field];
  }
  if ('quote' in result)
    result.quote = compactQuote(result.quote, message.jid, options?.maxText);
  const media = record(result.media);
  if (media && media.fileName === null) {
    const slimMedia = { ...media };
    delete slimMedia.fileName;
    result.media = slimMedia;
  }
  // Absent reactions: no sender has a current reaction.
  if (Array.isArray(message.reactions)) {
    if (message.reactions.length === 0) delete result.reactions;
    else
      result.reactions = message.reactions.map((entry) => {
        const reaction = record(entry);
        if (!reaction) return entry;
        const slim = { ...reaction };
        if (slim.sender === null) delete slim.sender;
        if (slim.fromMe === false) delete slim.fromMe;
        return slim;
      });
  }
  // Absent participant: neither the key nor the message carried one (null or empty). Never inferred from the chat.
  if (message.participant === null || message.participant === '')
    delete result.participant;
  // Absent deletion: no local deletion or boundary evidence. Any observed evidence stays complete.
  const deletion = record(message.deletion);
  if (
    deletion !== undefined &&
    Object.keys(deletion).length === 3 &&
    deletion.status === 'unknown' &&
    deletion.source === null &&
    deletion.observedAt === null
  )
    delete result.deletion;
  return result;
}

function compactContact(value: unknown, source: unknown): unknown {
  const contact = record(value);
  if (!contact) return value;
  const result = { ...contact };
  if (contact.source === source) delete result.source;
  if (Array.isArray(contact.contacts))
    result.contacts = contact.contacts.map((value) => {
      const entry = record(value);
      const metadata = record(entry?.metadata);
      if (!entry || !metadata) return value;
      return {
        ...entry,
        metadata: Object.fromEntries(
          Object.entries(metadata).map(([name, value]) => {
            const field = record(value);
            // Equal per-field provenance inherits from this exact contact record, never a PN/LID alias.
            return [
              name,
              field &&
              field.source === entry.source &&
              field.observedAt === entry.observedAt
                ? { value: field.value }
                : value,
            ];
          }),
        ),
      };
    });
  return result;
}

/** Exactly the recovery a runtime reports while its connection is steadily open or offline. */
function steadyRecovery(recovery: unknown, connection: unknown): boolean {
  const value = record(recovery);
  return (
    value !== undefined &&
    (connection === 'open' || connection === 'offline') &&
    Object.keys(value).length === 6 &&
    value.state === connection &&
    value.reason === null &&
    value.code === null &&
    value.attempt === 0 &&
    value.nextRetryAt === null &&
    typeof value.since === 'number'
  );
}

function compactLinkedPeer(value: unknown): unknown {
  const peer = record(value);
  if (!peer) return value;
  if (peer.mapping === 'unknown') return undefined;
  if (peer.mapping !== 'known') return peer;
  const result = { ...peer };
  const activity = record(peer.activity);
  if (activity) {
    delete result.activity;
    if (activity.timestamp !== null && activity.timestamp !== undefined)
      result.activityAt = activity.timestamp;
  } else if (peer.activity === null) {
    delete result.activity;
  }
  if (result.unread === null) delete result.unread;
  if (result.archived === null) delete result.archived;
  if (result.latestIncoming === null) delete result.latestIncoming;
  else {
    const latest = record(result.latestIncoming);
    if (latest && latest.available === true) {
      const slim = { ...latest };
      delete slim.available;
      result.latestIncoming = slim;
    }
  }
  return result;
}

/** Compact envelope omits healthy/static defaults; status and start retain runtime health fields. */
function compactEnvelope(
  action: string,
  response: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...response };
  const healthCommand = action === 'status' || action === 'start';
  // Internal RPC correlation ID and static provenance invariants belong in full output.
  delete result.id;
  if (result.source === 'local') delete result.source;
  if (result.coverage === 'partial') delete result.coverage;
  if (result.appState === 'unknown') delete result.appState;
  if ('linkedPeer' in result) {
    const peer = compactLinkedPeer(result.linkedPeer);
    if (peer === undefined) delete result.linkedPeer;
    else result.linkedPeer = peer;
  }
  if (!healthCommand) {
    if (result.running === true) delete result.running;
    delete result.pid;
    delete result.receiveContinuity;
    if (result.connection === 'open') delete result.connection;
    if (
      result.receivedPendingNotifications === true ||
      response.connection === 'offline'
    )
      delete result.receivedPendingNotifications;
  }
  if (steadyRecovery(response.recovery, response.connection))
    delete result.recovery;
  const issues = response.issues;
  if (
    !Array.isArray(issues) ||
    !issues.every((code) => typeof code === 'string')
  )
    return result;
  if (!('activeIssues' in response)) {
    // An older daemon reports no activity; its history stays listed rather than guessed.
    if (issues.length === 0) delete result.issues;
    return result;
  }
  const active = response.activeIssues;
  const codes = Array.isArray(active)
    ? active.map((value) => record(value)?.code)
    : [];
  const recorded = new Set(issues);
  if (
    !Array.isArray(active) ||
    !codes.every((code) => typeof code === 'string' && recorded.has(code)) ||
    new Set(codes).size !== codes.length
  )
    return result;
  delete result.issues;
  if (active.length === 0) delete result.activeIssues;
  const inactive = recorded.size - codes.length;
  if (healthCommand && inactive > 0) result.inactiveIssues = inactive;
  return result;
}

/** Status keeps capture health and loss counters; full detail stays in full output and `observability status`. */
function compactObservability(value: unknown): unknown {
  const observability = record(value);
  if (!observability) return value;
  const summary: Record<string, unknown> = {};
  for (const field of [
    'configured',
    'enabled',
    'effective',
    'degraded',
    'dropped',
    'captureCompleteness',
  ])
    if (field in observability) summary[field] = observability[field];
  if (
    'preferenceWatchDegraded' in observability &&
    observability.preferenceWatchDegraded !== false
  )
    summary.preferenceWatchDegraded = observability.preferenceWatchDegraded;
  return summary;
}

function compactStatus(value: unknown): unknown {
  const status = record(value);
  if (!status) return value;
  const result = { ...status };
  if ('observability' in status)
    result.observability = compactObservability(status.observability);
  // Active issues stay in the envelope; the timed history of every code is in full output.
  if (Array.isArray(status.issueHistory)) delete result.issueHistory;
  return result;
}

function truncateMessage(value: unknown, maxText: number): unknown {
  const msg = record(value);
  if (!msg) return value;
  const result = truncateText(msg, maxText);
  const quote = record(result.quote);
  if (quote && typeof quote.text === 'string') {
    const truncatedQuote = truncateText(quote, maxText);
    if (truncatedQuote !== quote) result.quote = truncatedQuote;
  }
  return result;
}

function applyMaxText(
  action: string,
  data: unknown,
  maxText: number | undefined,
): unknown {
  if (maxText === undefined) return data;
  if (action === 'chats' && Array.isArray(data))
    return data.map((value) => {
      const chat = record(value);
      const last = record(chat?.lastMessage);
      if (!chat || !last) return value;
      const truncated = truncateText(last, maxText);
      return truncated === last ? value : { ...chat, lastMessage: truncated };
    });
  if ((action === 'messages' || action === 'search') && Array.isArray(data))
    return data.map((value) => truncateMessage(value, maxText));
  if (action === 'messages' || action === 'incoming') {
    const listing = record(data);
    if (listing && Array.isArray(listing.messages))
      return {
        ...listing,
        messages: listing.messages.map((value) =>
          truncateMessage(value, maxText),
        ),
      };
  }
  return data;
}

/** Pure presentation of an already-public response. No SDK, store, retry or tokenization work. */
export function formatResponse(
  action: string,
  response: Record<string, unknown>,
  mode: OutputMode,
  options?: FormatOptions,
): Record<string, unknown> {
  if (response.ok !== true) return response;
  if (mode === 'full') {
    if (options?.maxText === undefined) return response;
    return {
      ...response,
      data: applyMaxText(action, response.data, options.maxText),
    };
  }
  let data = response.data;
  const maxText = options?.maxText;
  switch (action) {
    case 'status':
    case 'start':
      data = compactStatus(data);
      break;
    case 'chats':
      if (Array.isArray(data))
        data = data.map((value) => compactChat(value, maxText));
      break;
    case 'chat':
      data = compactChat(data, maxText);
      break;
    case 'messages':
    case 'search': {
      // Same array type as full output; omit repeated JID when caller already filtered by --jid.
      if (Array.isArray(data)) {
        data = data.map((value) =>
          compactMessage(value, { omitJid: options?.omitJid, maxText }),
        );
        break;
      }
      // messages --after: the same listing envelope as incoming; hoist repeated jid.
      const listing = record(data);
      if (listing && Array.isArray(listing.messages))
        data = {
          ...listing,
          messages: listing.messages.map((value) =>
            compactMessage(value, { omitJid: listing.jid, maxText }),
          ),
        };
      break;
    }
    case 'incoming': {
      const listing = record(data);
      if (listing && Array.isArray(listing.messages))
        data = {
          ...listing,
          messages: listing.messages.map((value) =>
            compactMessage(value, {
              omitJid: listing.jid,
              maxText,
              incoming: true,
            }),
          ),
        };
      break;
    }
    case 'contact':
      data = compactContact(data, response.source);
      break;
    case 'contacts':
      if (Array.isArray(data)) data = data.map(compactContactResult);
      break;
    case 'resolve': {
      const resolution = record(data);
      if (resolution)
        data = {
          ...resolution,
          contact: compactContact(resolution.contact, response.source),
        };
      break;
    }
    case 'archive':
    case 'unarchive':
    case 'read':
    case 'unread': {
      const mutation = record(data);
      if (mutation) {
        const result: Record<string, unknown> = {
          ...mutation,
          localChat: compactChat(mutation.localChat),
        };
        delete result.note;
        data = result;
      }
      break;
    }
    case 'resync': {
      const resync = record(data);
      if (resync) {
        const result = { ...resync };
        delete result.note;
        data = result;
      }
      break;
    }
  }
  return { ...compactEnvelope(action, response), data };
}
