/**
 * Fields the CLI reads or branches on. On a decoded protobuf an unset field is
 * not an own property: it resolves on the prototype (null, an empty array, a
 * default). Those resolutions are part of the shape only for these names, so
 * an unrelated field added to WAProto does not change a snapshot.
 */
export const BRANCH_FIELDS = new Set([
  'key',
  'remoteJid',
  'remoteJidAlt',
  'participant',
  'participantAlt',
  'fromMe',
  'id',
  'message',
  'messageStubType',
  'messageStubParameters',
  'messageTimestamp',
  'status',
  'userReceipt',
  'protocolMessage',
  'type',
  'editedMessage',
  'timestampMs',
  'secretEncryptedMessage',
  'secretEncType',
  'targetMessageKey',
  'reactionMessage',
  'encReactionMessage',
  'messageContextInfo',
  'messageSecret',
  'conversation',
  'extendedTextMessage',
  'text',
  'conversationTimestamp',
  'unreadCount',
  'markedAsUnread',
  'archived',
  'archiveChatAction',
  'markChatAsReadAction',
  'read',
  'messageRange',
]);

/** protobufjs decodes 64-bit fields as Long objects. */
const isLong = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)
    ?.constructor?.name === 'Long';

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === null || prototype === Object.prototype;
};

/** Values the SDK generates at random; replaced by a stable label. */
export type Volatile = Map<string, string>;

function describe(value: unknown, volatile: Volatile): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string')
    return volatile.has(value)
      ? `string <${volatile.get(value)}>`
      : JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  if (typeof value === 'bigint') return `bigint ${value}`;
  if (isLong(value)) return `Long ${String(value)}`;
  if (Buffer.isBuffer(value)) return 'Buffer';
  if (value instanceof Uint8Array) return 'Uint8Array';
  if (Array.isArray(value)) return `Array(${value.length})`;
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value) as object | null;
    const name =
      prototype === null
        ? 'null-prototype'
        : (prototype.constructor as { name?: string } | undefined)?.name;
    return name === 'Object' ? '{}' : `${name ?? 'anonymous'} {}`;
  }
  return typeof value;
}

/**
 * One line per observable field: `path = value` for own properties (an own
 * `undefined` is kept, as it differs from an absent key), and
 * `path ~ value` for a branch field that resolves on the prototype.
 */
export function shapeLines(
  value: unknown,
  volatile: Volatile,
  path = '',
  seen = new Set<object>(),
): string[] {
  const lines = [`${path || '.'} = ${describe(value, volatile)}`];
  if (
    value === null ||
    typeof value !== 'object' ||
    value instanceof Uint8Array ||
    isLong(value)
  )
    return lines;
  if (seen.has(value)) return [`${path} = <cycle>`];
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      lines.push(...shapeLines(item, volatile, `${path}[${index}]`, seen)),
    );
    seen.delete(value);
    return lines;
  }
  const plain = isPlain(value);
  // protobufjs decodes every repeated field as an own empty array; outside the
  // branch fields those only track WAProto additions, not behaviour.
  const own = Object.keys(value)
    .filter((name) => {
      const field = (value as Record<string, unknown>)[name];
      return (
        plain ||
        BRANCH_FIELDS.has(name) ||
        !(Array.isArray(field) && field.length === 0)
      );
    })
    .sort();
  for (const name of own)
    lines.push(
      ...shapeLines(
        (value as Record<string, unknown>)[name],
        volatile,
        `${path}.${name}`,
        seen,
      ),
    );
  for (const name of [...BRANCH_FIELDS].sort())
    if (!Object.hasOwn(value, name) && name in value)
      lines.push(
        `${path}.${name} ~ ${describe((value as Record<string, unknown>)[name], volatile)}`,
      );
  seen.delete(value);
  return lines;
}
