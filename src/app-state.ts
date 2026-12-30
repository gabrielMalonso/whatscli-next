import {
  getBinaryNodeChild,
  getBinaryNodeChildren,
  proto,
  toNumber,
} from 'baileys';
import type {
  BinaryNode,
  ChatMutation,
  SocketConfig,
  WAMessageKey,
  WAPatchCreate,
  WAPatchName,
} from 'baileys';
import { isLid, isPn } from './identity.js';
import { soundFrom } from './sticker-sound.js';
import type { StickerSound } from './sticker-sound.js';
import type { RequestRecord } from './store-types.js';

/**
 * What the SDK's app-state notices mean to the CLI. The fork only hands over
 * raw data (`config.onAppState`); these projections decide what may leave it:
 * names, versions, message keys and times, never payloads or key material.
 */
export type AppStateNotice = Parameters<
  NonNullable<SocketConfig['onAppState']>
>[0];

/**
 * A read or archive action: decoded from another device's record (`sync`), or
 * the CLI's own patch once the SDK committed it (`local-echo`).
 */
export type ChatAppStateAction = {
  collection: WAPatchName;
  version: number;
  jid: string;
  action:
    | { kind: 'mark-read'; read: boolean }
    | { kind: 'archive'; archived: boolean };
  /** Supplied by the action, not the local receipt time. */
  timestamp?: number | undefined;
  messageRange?:
    | {
        lastMessageTimestamp?: number | undefined;
        lastSystemMessageTimestamp?: number | undefined;
        messages?:
          | {
              id?: string | undefined;
              fromMe?: boolean | undefined;
              participant?: string | undefined;
              timestamp?: number | undefined;
            }[]
          | undefined;
      }
    | undefined;
} & (
  | { source: 'local-echo'; requestId?: string }
  | { source: 'sync'; initialSync: boolean }
);

/** The server's answer to a CLI patch; never proof that a phone applied it. */
export type AppStatePatchResponse = {
  collection: WAPatchName;
  version: number;
  requestId?: string;
} & (
  | { status: 'version-matched'; serverVersion: number }
  | { status: 'response-received'; serverVersion?: number }
);

type ActionContext =
  | {
      source: 'local-echo';
      collection: WAPatchName;
      version: number;
      requestId: string;
    }
  | {
      source: 'sync';
      collection: WAPatchName;
      version: number;
      initialSync: boolean;
    };

const optionalNumber = (value: Parameters<typeof toNumber>[0]) =>
  value === undefined || value === null ? undefined : toNumber(value);

/** The read or archive action of a decoded mutation; undefined for any other. */
export function chatAppStateAction(
  { index, syncAction: { value } }: ChatMutation,
  context: ActionContext,
): ChatAppStateAction | undefined {
  const jid = index[1];
  const read = value?.markChatAsReadAction;
  const archive = value?.archiveChatAction;
  if (!jid) return undefined;
  let action: ChatAppStateAction['action'];
  if (typeof read?.read === 'boolean')
    action = { kind: 'mark-read', read: read.read };
  else if (typeof archive?.archived === 'boolean')
    action = { kind: 'archive', archived: archive.archived };
  else return undefined;
  const range = read?.messageRange ?? archive?.messageRange;
  const text = (field: unknown) =>
    typeof field === 'string' ? field : undefined;
  return {
    ...context,
    jid,
    action,
    timestamp: optionalNumber(value?.timestamp),
    messageRange: range
      ? {
          lastMessageTimestamp: optionalNumber(range.lastMessageTimestamp),
          lastSystemMessageTimestamp: optionalNumber(
            range.lastSystemMessageTimestamp,
          ),
          messages: range.messages?.map(({ key, timestamp }) => ({
            id: text(key?.id),
            fromMe: typeof key?.fromMe === 'boolean' ? key.fromMe : undefined,
            participant: text(key?.participant),
            timestamp: optionalNumber(timestamp),
          })),
        }
      : undefined,
  };
}

/** A chat pinned or unpinned on another device. */
export function pinAction({
  index,
  syncAction: { value },
}: ChatMutation):
  { jid: string; pinned: boolean; timestamp: number } | undefined {
  if (index[0] !== 'pin_v1' || !index[1] || !value?.pinAction) return undefined;
  // As in the SDK, without a value the chat is not pinned.
  const pinned = value.pinAction.pinned === true;
  const timestamp = optionalNumber(value.timestamp) ?? Date.now();
  return { jid: index[1], pinned, timestamp };
}

/**
 * The key of another person's group message deleted only for the account. The
 * author is in the last position of the index, which the SDK's event leaves out.
 */
export function deletedGroupMessage({
  index: [action, jid, id, fromMe, author],
}: ChatMutation):
  Required<Pick<WAMessageKey, 'remoteJid' | 'id' | 'participant'>> | undefined {
  return action === 'deleteMessageForMe' &&
    jid?.endsWith('@g.us') &&
    id &&
    fromMe === '0' &&
    author &&
    (isLid(author) || isPn(author))
    ? { remoteJid: jid, id, participant: author }
    : undefined;
}

export type StarAction = {
  jid: string;
  id: string;
  fromMe: boolean;
  /** Only for another person's group message. */
  author?: string;
  starred: boolean;
  time: number;
};

/** A message starred or unstarred on another device. */
export function starAction({
  index: [action, jid, id, fromMe, author],
  syncAction: { value },
}: ChatMutation): StarAction | undefined {
  const starred = value?.starAction?.starred;
  return action === 'star' &&
    jid &&
    id &&
    (fromMe === '0' || fromMe === '1') &&
    typeof starred === 'boolean'
    ? {
        jid,
        id,
        fromMe: fromMe === '1',
        ...(author && author !== '0' ? { author } : {}),
        starred,
        time: optionalNumber(value?.timestamp) ?? Date.now(),
      }
    : undefined;
}

export type FavoriteSticker = {
  /** Its name, in the index of the record. Its file can have another (`favorite-file.ts`). */
  sha256: string;
  favorite: boolean;
  time: number;
  /** Where its file is and what opens it, as in the message that brought it. */
  link: {
    directPath: string | null;
    /** In base64. */
    mediaKey: string | null;
    fileEncSha256: string | null;
    mimetype: string | null;
    width: number | null;
    height: number | null;
    /** Of another format. */
    other: boolean;
    /** Its sound, or null for none. Absent when not known: the core of the SDK drops it from every notice. */
    sound?: StickerSound | null;
    /** Only of one with a sound: the whole record, in base64, to be written again as it is. */
    record?: string;
  };
};

/** A sticker added to the favorites of the account, or taken out, on another device. */
export function favoriteStickerAction({
  index: [name, hash = ''],
  syncAction: { value },
}: ChatMutation): FavoriteSticker | undefined {
  const action = value?.stickerAction;
  const sha256 = Buffer.from(hash, 'base64');
  if (name !== 'favoriteSticker' || !action || sha256.length !== 32)
    return undefined;
  const text = (bytes: Uint8Array | null | undefined) =>
    bytes?.length ? Buffer.from(bytes).toString('base64') : null;
  const { StickerAction } = proto.SyncActionValue;
  return {
    sha256: sha256.toString('hex'),
    favorite: action.isFavorite === true,
    time: optionalNumber(value.timestamp) ?? Date.now(),
    link: {
      directPath: action.directPath || null,
      mediaKey: text(action.mediaKey),
      fileEncSha256: text(action.fileEncSha256),
      mimetype: action.mimetype || null,
      width: action.width || null,
      height: action.height || null,
      other: action.isLottie === true,
      ...(action.audio
        ? {
            sound: soundFrom(action.audio),
            record: text(StickerAction.encode(action).finish())!,
          }
        : {}),
    },
  };
}

/**
 * What the raw reply to a CLI patch proves. Undefined for a missing reply or
 * one carrying an error: the outcome stays uncertain, whatever the SDK did.
 */
export function patchResponse(
  patch: Pick<WAPatchCreate, 'type'>,
  version: number,
  reply: BinaryNode | undefined,
  requestId: string,
): AppStatePatchResponse | undefined {
  if (!reply?.attrs) return undefined;
  const failed = (node: BinaryNode) =>
    node.attrs.type === 'error' || getBinaryNodeChild(node, 'error');
  const collections = getBinaryNodeChildren(
    getBinaryNodeChild(reply, 'sync'),
    'collection',
  );
  if ([reply, ...collections].some(failed)) return undefined;
  const text = collections.find(({ attrs }) => attrs.name === patch.type)?.attrs
    .version;
  const parsed = text && /^\d+$/.test(text) ? Number(text) : undefined;
  const serverVersion = Number.isSafeInteger(parsed) ? parsed : undefined;
  const common = { collection: patch.type, version, requestId };
  return reply.attrs.type === 'result' && serverVersion === version
    ? { ...common, status: 'version-matched', serverVersion }
    : {
        ...common,
        status: 'response-received',
        ...(serverVersion === undefined ? {} : { serverVersion }),
      };
}

/**
 * Whether WhatsApp refused the patch itself, so that the same one would be
 * refused again. The SDK puts the server's code in `data`, and never there for
 * a timeout or a lost connection. A conflict, or too many requests, passes.
 */
export function isRefusal(error: unknown): boolean {
  const code =
    error instanceof Error && 'data' in error ? error.data : undefined;
  return (
    typeof code === 'number' &&
    code >= 400 &&
    code < 500 &&
    ![408, 409, 429].includes(code)
  );
}

/**
 * What `appPatches` says of a list that WhatsApp did not take: `conflict` when
 * another device changed the collection and that is known here by now, `later`
 * when it could not be synced or there are too many requests, and `too-large`. Undefined for any other error,
 * after which the list may be in WhatsApp.
 */
export function notTaken(
  error: unknown,
): 'conflict' | 'later' | 'too-large' | undefined {
  const { data, output } = Object(error) as {
    data?: { appPatches?: string; synced?: boolean } | number | null;
    output?: { statusCode?: number };
  };
  if (typeof data === 'number') return data === 429 ? 'later' : undefined;
  if (data?.appPatches === 'too-large') return 'too-large';
  if (data?.appPatches === 'conflict' && data.synced) return 'conflict';
  return output?.statusCode === 409 ? 'later' : undefined;
}

/** The answer as a request keeps it. Undefined for one that no patch of the CLI can get. */
export function recordedResponse({
  collection,
  version,
  status,
  serverVersion,
}: AppStatePatchResponse): RequestRecord['appStateResponse'] {
  const known = (value: number, least: number) =>
    Number.isSafeInteger(value) && value >= least;
  if (
    (collection !== 'regular_low' && collection !== 'regular_high') ||
    !known(version, 1) ||
    (serverVersion !== undefined && !known(serverVersion, 0))
  )
    return undefined;
  const common = { collection, version, receivedAt: Date.now() };
  if (status === 'version-matched')
    return serverVersion === version
      ? { ...common, status, serverVersion }
      : undefined;
  return status === 'response-received'
    ? {
        ...common,
        status,
        ...(serverVersion === undefined ? {} : { serverVersion }),
      }
    : undefined;
}
