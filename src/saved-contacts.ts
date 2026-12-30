import {
  aesDecrypt,
  chatModificationToAppPatch,
  hkdf,
  hmacSign,
  proto,
  toNumber,
} from 'baileys';
import type { WAPatchCreate, WASocket } from 'baileys';
import { getAppStateSyncKeyVersionIds } from 'baileys/lib/Utils/app-state.js';
import {
  keysOf,
  nothingRead,
  readCollection,
  readingFailure,
} from './app-state-read.js';
import type { Reading } from './app-state-read.js';
import { notTaken } from './app-state.js';
import { CommandError } from './errors.js';
import { NotSentError } from './send-media.js';
import type { Store } from './store.js';

/** Where WhatsApp has the contacts of an account, as the SDK writes them. */
const COLLECTION = 'critical_unblock_low';
/** The version of a contact's record, as the SDK writes it. */
const API_VERSION = 2;
/** After the last request, how long what was read stays in memory. */
const KEPT_MS = 10 * 60_000;
/** How many times one request finds that the contacts changed meanwhile before it gives up. */
const CONFLICTS = 3;

type SyncdRecord = proto.ISyncdRecord;
type ContactAction = proto.SyncActionValue.IContactAction;
type Kept = {
  account: string | undefined;
  reading: Reading;
  /** Each live record by the MAC of its index, still encrypted: only the one asked for is opened. */
  records: Map<string, SyncdRecord>;
};

/** What a client saw of a contact, which must still be so when it is changed. */
export type ContactSeen =
  | { saved: false }
  | {
      saved: true;
      firstName: string;
      lastName: string;
      /** Whether it is in the phone's own contacts too. Null when the record does not say. */
      onPhone: boolean | null;
    };
/** What WhatsApp has of a person in the account's contacts. */
export type SavedContact = { jid: string } & ContactSeen;
export type ContactChange = {
  jid: string;
  firstName: string;
  lastName: string;
  /** Null only to leave a record that does not say it as it is. */
  onPhone: boolean | null;
  was: ContactSeen;
};
/** A change ready to leave, from the contacts as they were at a version. */
type Ready = { version: number; patch: WAPatchCreate };

const refusals = {
  'contacts-not-read':
    'The contacts of the account could not be read whole from WhatsApp',
  'unknown-contact-fields':
    'WhatsApp has something of this contact that this version does not know, and would lose',
  'saved-without-number':
    'This person is in the contacts without the number, and is changed on the phone only',
  'contact-changed': 'The contact is not as it was when the change was made',
  'mapping-conflict': 'There is contradictory evidence of who has this number',
} as const;
const refuse = (reason: keyof typeof refusals, more: object = {}) =>
  new CommandError(
    'PRECONDITION_FAILED',
    `${refusals[reason]}; nothing was changed`,
    { details: { reason, ...more } },
  );

type Source = {
  /** The open socket, or a refusal. */
  connected(): Pick<WASocket, 'query' | 'getMediaHost'>;
  /** The JID of the linked account. */
  me(): string | undefined;
  /** Sends one own patch, and rejects without a usable answer. */
  send(key: string, patch: WAPatchCreate): Promise<unknown>;
};

/**
 * The contacts of the account as WhatsApp has them. The SDK tells of each change without the
 * fields that its core does not know, so nobody could write a contact again from that without a
 * loss. They are read from WhatsApp only when a client asks for one: all of them the first time,
 * then what changed. What was read stays in memory for a while, and is never stored.
 */
export class SavedContacts {
  private readonly ending = new AbortController();
  private kept: Kept | undefined;
  private forgetting: NodeJS.Timeout | undefined;
  /** The end of the last reading: one goes on from the other. */
  private line: Promise<unknown> = Promise.resolve();
  /** The end of the last writing, and apart from the readings, which each one waits for. */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Pick<Store, 'get' | 'getMany' | 'contactView'>,
    private readonly source: Source,
  ) {}

  /** A person by the number, as WhatsApp has them now. */
  async of(jid: string): Promise<SavedContact> {
    return { jid, ...(await this.look(jid)).seen };
  }

  /** What would be written, or a refusal when the contact is not as the client saw it. */
  async prepare({ jid, was, ...wanted }: ContactChange): Promise<Ready> {
    const { seen, action = {}, version, lid } = await this.look(jid);
    if (!isSameContact(seen, was)) throw refuse('contact-changed');
    const { firstName, lastName, onPhone } = wanted;
    // Names that stay are left as they are written, also when they are told apart in another way.
    const areNew =
      !seen.saved || seen.firstName !== firstName || seen.lastName !== lastName;
    const contact: ContactAction = {
      ...(seen.saved || !lid ? {} : { lidJid: lid }),
      ...action,
      ...(areNew
        ? { firstName, fullName: `${firstName} ${lastName}`.trim() }
        : {}),
      ...(onPhone === null ? {} : { saveOnPrimaryAddressbook: onPhone }),
    };
    return { version, patch: chatModificationToAppPatch({ contact }, jid) };
  }

  /**
   * Writes it over the version that it was prepared from, and never over another one: WhatsApp
   * refuses a patch for an older version, and the SDK one made before a sync. Then nothing was
   * written, so the contact is read and compared again. Any other failure is uncertain. One at a
   * time: the SDK puts its own patches in line, and lets the second one go over the first.
   */
  write(key: string, change: ContactChange, first: Ready): Promise<void> {
    const writing = this.writing.then(() => this.writeNow(key, change, first));
    this.writing = writing.catch(() => undefined);
    return writing;
  }

  private async writeNow(
    key: string,
    change: ContactChange,
    first: Ready,
  ): Promise<void> {
    let ready = first;
    for (let conflicts = 0; ; conflicts++) {
      // It can have waited for another one, and the connection ended meanwhile.
      try {
        this.source.connected();
      } catch (error) {
        throw new NotSentError('contacts-busy', error);
      }
      if (this.followed() <= ready.version)
        try {
          await this.source.send(key, ready.patch);
          return;
        } catch (error) {
          const reason = notTaken(error);
          if (!reason) throw error;
          if (reason !== 'conflict')
            throw new NotSentError('contacts-busy', error);
        }
      if (conflicts === CONFLICTS)
        throw new NotSentError('contacts-busy', undefined);
      try {
        ready = await this.prepare(change);
      } catch (error) {
        const isChanged =
          error instanceof CommandError &&
          error.details?.reason === 'contact-changed';
        throw new NotSentError(
          isChanged ? 'contact-changed' : 'contacts-busy',
          error,
        );
      }
    }
  }

  /** The version that the SDK has, and writes over. */
  private followed(): number {
    return (
      this.store.get<{ version: number }>('app-state-sync-version', COLLECTION)
        ?.version ?? 0
    );
  }

  private async look(jid: string): Promise<{
    seen: ContactSeen;
    action?: ContactAction;
    version: number;
    lid: string | null;
  }> {
    const { status, lid } = this.store.contactView(jid).mapping;
    if (status === 'conflict') throw refuse('mapping-conflict');
    const { records, reading } = await this.read();
    const { version } = reading.state;
    const action = await this.open(records, ['contact', jid]);
    if (action)
      return {
        seen: { saved: true, ...namesOf(action) },
        action,
        version,
        lid,
      };
    for (const index of lid
      ? [
          ['contact', lid],
          ['lid_contact', lid],
        ]
      : [])
      if ((await this.find(records, index)).length)
        throw refuse('saved-without-number');
    return { seen: { saved: false }, version, lid };
  }

  async close(): Promise<void> {
    this.ending.abort();
    clearTimeout(this.forgetting);
    this.kept = undefined;
    await this.line;
  }

  private read(): Promise<Kept> {
    const reading = this.line.then(() => this.readNow());
    // Without what was read, which would then stay here.
    this.line = reading.then(
      () => undefined,
      () => undefined,
    );
    return reading;
  }

  private async readNow(): Promise<Kept> {
    const socket = this.source.connected();
    const account = this.source.me();
    const before = this.kept?.account === account ? this.kept : undefined;
    // One that fails half way leaves nothing to go on from.
    this.kept = undefined;
    clearTimeout(this.forgetting);
    let records = before?.records ?? new Map<string, SyncdRecord>();
    let reading: Reading;
    try {
      reading = await readCollection(
        COLLECTION,
        socket,
        keysOf(this.store),
        this.ending.signal,
        before?.reading ?? nothingRead(),
        async (part) => {
          if (part.isSnapshot) records = new Map();
          for (const one of await part.records()) {
            const [record, operation] =
              'record' in one
                ? [one.record, (one as proto.ISyncdMutation).operation]
                : [one as proto.ISyncdRecord, undefined];
            if (!record?.index?.blob) continue;
            const index = Buffer.from(record.index.blob).toString('base64');
            if (operation === proto.SyncdMutation.SyncdOperation.REMOVE)
              records.delete(index);
            else records.set(index, record);
          }
        },
      );
    } catch (cause) {
      throw refuse('contacts-not-read', { cause: readingFailure(cause) });
    }
    const all = Object.keys(reading.state.indexValueMap);
    if (
      !reading.complete ||
      all.length !== records.size ||
      !all.every((index) => records.has(index))
    )
      throw refuse('contacts-not-read', { cause: 'incomplete' });
    this.kept = { account, reading, records };
    this.forgetting = setTimeout(() => {
      this.kept = undefined;
      this.forgetting = undefined;
    }, KEPT_MS).unref();
    return this.kept;
  }

  /**
   * The records with this index, and the key that opens each. A key of the account that replaced
   * another one gives the same contact a second record, until somebody takes the old one out.
   */
  private async find(records: Kept['records'], index: string[]) {
    const ids = new Set(
      [...records.values()].map(({ keyId }) =>
        Buffer.from(keyId?.id ?? []).toString('base64'),
      ),
    );
    const keys = await keysOf(this.store)(
      [...ids].flatMap(getAppStateSyncKeyVersionIds),
    );
    const found = new Map<string, { record: SyncdRecord; key: Buffer }>();
    for (const { keyData } of Object.values(keys)) {
      if (!keyData?.length) continue;
      // The keys that WhatsApp derives from it: of the index, then of the value.
      const derived = Buffer.from(
        await hkdf(keyData, 160, { info: 'WhatsApp Mutation Keys' }),
      );
      const mac = hmacSign(
        Buffer.from(JSON.stringify(index)),
        derived.subarray(0, 32),
      ).toString('base64');
      const record = records.get(mac);
      if (record) found.set(mac, { record, key: derived.subarray(32, 64) });
    }
    return [...found.values()];
  }

  private async open(
    records: Kept['records'],
    index: string[],
  ): Promise<ContactAction | undefined> {
    const [newest, next] = (await this.find(records, index))
      .map(({ record, key }) => {
        // Its MAC, at the end, was checked by the reading.
        const { blob } = record.value!;
        const written = aesDecrypt(Buffer.from(blob!).subarray(0, -32), key);
        const data = proto.SyncActionData.decode(written);
        return { written, data, at: toNumber(data.value?.timestamp ?? 0) };
      })
      .sort((a, b) => b.at - a.at);
    if (!newest) return undefined;
    if (newest.at === next?.at)
      throw refuse('contacts-not-read', { cause: 'two-records' });
    const { written, data } = newest;
    const { contactAction, ...others } = data.value ?? {};
    // The decoder leaves out what it does not know, so the same written again is shorter.
    if (
      !contactAction ||
      Object.keys(others).some((field) => field !== 'timestamp') ||
      // Written by a later version, which means more by the same fields.
      (data.version ?? 0) > API_VERSION ||
      proto.SyncActionData.encode(data).finish().length !== written.length
    )
      throw refuse('unknown-contact-fields');
    return contactAction;
  }
}

export const isSameContact = (a: ContactSeen, b: ContactSeen): boolean =>
  a.saved && b.saved
    ? a.firstName === b.firstName &&
      a.lastName === b.lastName &&
      a.onPhone === b.onPhone
    : a.saved === b.saved;

/** The first name is only told apart when the whole one begins with it. */
export function namesOf({
  fullName,
  firstName,
  saveOnPrimaryAddressbook,
}: ContactAction) {
  const [full = '', first = ''] = [fullName, firstName].map((name) =>
    (name ?? '').trim(),
  );
  const isApart = first && full.startsWith(`${first} `);
  return {
    firstName: isApart ? first : full || first,
    lastName: isApart ? full.slice(first.length).trim() : '',
    onPhone: saveOnPrimaryAddressbook ?? null,
  };
}
