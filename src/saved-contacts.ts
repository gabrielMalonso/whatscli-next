import { aesDecrypt, hkdf, hmacSign, proto, toNumber } from 'baileys';
import type { WASocket } from 'baileys';
import { getAppStateSyncKeyVersionIds } from 'baileys/lib/Utils/app-state.js';
import {
  keysOf,
  nothingRead,
  readCollection,
  readingFailure,
} from './app-state-read.js';
import type { Reading } from './app-state-read.js';
import { CommandError } from './errors.js';
import type { Store } from './store.js';

/** Where WhatsApp has the contacts of an account, as the SDK writes them. */
const COLLECTION = 'critical_unblock_low';
/** After the last request, how long what was read stays in memory. */
const KEPT_MS = 10 * 60_000;

type SyncdRecord = proto.ISyncdRecord;
type ContactAction = proto.SyncActionValue.IContactAction;
type Kept = {
  account: string | undefined;
  reading: Reading;
  /** Each live record by the MAC of its index, still encrypted: only the one asked for is opened. */
  records: Map<string, SyncdRecord>;
};

/** What WhatsApp has of a person in the account's contacts. */
export type SavedContact =
  | { jid: string; saved: false }
  | {
      jid: string;
      saved: true;
      firstName: string;
      lastName: string;
      /** Whether it is in the phone's own contacts too. Null when the record does not say. */
      onPhone: boolean | null;
    };

const refusals = {
  'contacts-not-read':
    'The contacts of the account could not be read whole from WhatsApp',
  'unknown-contact-fields':
    'WhatsApp has something of this contact that this version does not know, and would lose',
  'saved-without-number':
    'This person is in the contacts without the number, and is changed on the phone only',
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

  constructor(
    private readonly store: Pick<Store, 'getMany' | 'contactView'>,
    private readonly source: Source,
  ) {}

  /** A person by the number, as WhatsApp has them now. */
  async of(jid: string): Promise<SavedContact> {
    const { status, lid } = this.store.contactView(jid).mapping;
    if (status === 'conflict') throw refuse('mapping-conflict');
    const { records } = await this.read();
    const action = await this.open(records, ['contact', jid]);
    if (action) return { jid, saved: true, ...namesOf(action) };
    for (const index of lid
      ? [
          ['contact', lid],
          ['lid_contact', lid],
        ]
      : [])
      if ((await this.find(records, index)).length)
        throw refuse('saved-without-number');
    return { jid, saved: false };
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
      proto.SyncActionData.encode(data).finish().length !== written.length
    )
      throw refuse('unknown-contact-fields');
    return contactAction;
  }
}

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
