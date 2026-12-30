import type { Chat, Contact, WAMessageKey } from 'baileys';
import { isLid, isPn } from './identity.js';
import type { IdentitySource, RecipientCheck } from './identity.js';
import { fold } from './store-classify.js';
import { decode } from './store-codec.js';
import { namedByLidSql, notResolvedEdit, pnDeletedSql } from './store-sql.js';
import { labelFields } from './store-types.js';
import type {
  ContactLabel,
  ContactMetadata,
  ContactRecord,
  ContactSummary,
  Joined,
  StoreRecords,
} from './store-types.js';

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get' | 'set' | 'inTransaction'>;

/** Answers of `knownPeer` kept at most, about 1 MB; then the map starts again. */
const KEPT_PEERS = 10_000;

/** The name in the account's contacts, which every change brings, and not one that came with old messages. */
const ofContacts = ({ metadata: { name } }: ContactRecord): boolean =>
  name?.source === 'contacts.upsert';

/**
 * The half whose saved name counts comes first: WhatsApp renames a contact under one JID
 * only, and what came with old messages stays under the other. Clients show the first name.
 */
const byName = (a: ContactRecord, b: ContactRecord): number => {
  const [one, other] = [a.metadata.name, b.metadata.name];
  if (!one || !other) return 0;
  return (
    Number(ofContacts(b)) - Number(ofContacts(a)) ||
    other.observedAt - one.observedAt
  );
};

/** Who is who: number and LID mappings with their provenance, names, and the two halves of a person. */
export class Contacts {
  /**
   * Answers of `knownPeer`, null for no proven half. Only what is committed gets
   * here: inside a transaction the table answers, so no rollback, SQLite's own
   * on a full disk included, can leave a pair that the table does not have.
   */
  private readonly peers = new Map<string, string | null>();

  constructor(private readonly store: Source) {}

  /** Keep every distinct association, including contradictions; never last-write-wins identity. */
  observeMapping(
    pn: unknown,
    lid: unknown,
    source: IdentitySource,
    observedAt: number | null = Date.now(),
  ): void {
    if (
      typeof pn !== 'string' ||
      typeof lid !== 'string' ||
      !isPn(pn) ||
      !isLid(lid)
    )
      return;
    // The only writer of this table. A pair that either half already proves has no
    // other row at either end, so one more sighting of it changes no answer. Any
    // other pair can change those of several JIDs.
    if (this.peers.get(pn) !== lid && this.peers.get(lid) !== pn)
      this.peers.clear();
    this.store
      .statement(
        `INSERT INTO identity_mappings VALUES (?,?,?,?) ON CONFLICT(pn,lid,source)
      DO UPDATE SET observed_at=COALESCE(MAX(observed_at,excluded.observed_at),observed_at,excluded.observed_at)`,
      )
      .run(pn, lid, source, observedAt);
  }

  observeSdkMapping(id: string, value: unknown): void {
    // Baileys LIDMappingStore writes PN-user -> LID-user and LID-user_reverse -> PN-user.
    // Both directions are evidence, so stale/conflicting reverse entries remain visible.
    if (typeof value !== 'string') return;
    const [pn, lid] = id.endsWith('_reverse')
      ? [value, id.slice(0, -8)]
      : [id, value];
    this.observeMapping(
      `${pn}@s.whatsapp.net`,
      `${lid}@lid`,
      'baileys.key-store',
    );
  }

  /** True when a name, or whose other JID it is, changed. */
  observeContact(contact: Partial<Contact>, source: IdentitySource): boolean {
    const jid = contact.id;
    if (!jid || (!isPn(jid) && !isLid(jid))) return false;
    const peer = this.knownPeer(jid);
    let changed = false;
    const observedAt = Date.now();
    const previous = this.store.get<ContactRecord>('contact', jid);
    const metadata: ContactMetadata = { ...previous?.metadata };
    for (const field of [
      'name',
      'notify',
      'username',
      'verifiedName',
      'status',
    ] as const) {
      if (typeof contact[field] === 'string') {
        changed ||= metadata[field]?.value !== contact[field];
        metadata[field] = { value: contact[field], source, observedAt };
      }
    }
    this.store.set('contact', jid, {
      jid,
      source,
      observedAt,
      metadata,
    } satisfies ContactRecord);
    const pn = isPn(jid) ? jid : contact.phoneNumber;
    const lid = isLid(jid) ? jid : contact.lid;
    this.observeMapping(pn, lid, source, observedAt);
    // Contradictory same-domain fields must be retained too, rather than hidden by id.
    if (contact.phoneNumber && contact.lid)
      this.observeMapping(contact.phoneNumber, contact.lid, source, observedAt);
    return changed || this.knownPeer(jid) !== peer;
  }

  recipientCheck(jid: string): RecipientCheck | undefined {
    return this.store.get<RecipientCheck>('recipient-check', jid);
  }

  observeMessageIdentities(key: WAMessageKey): void {
    for (const [first, second] of [
      [key.remoteJid, key.remoteJidAlt],
      [key.participant, key.participantAlt],
    ]) {
      if (first && second) {
        if (isPn(first)) this.observeMapping(first, second, 'message-key');
        else if (isLid(first))
          this.observeMapping(second, first, 'message-key');
      }
    }
  }

  resolveMapping(jid: string) {
    // Include reverse conflicts at the other endpoint (PN -> LID -> another PN, or vice versa).
    const evidence = this.store
      .statement(
        `SELECT pn,lid,source,observed_at FROM identity_mappings
      WHERE pn=? OR lid=? OR pn IN (SELECT pn FROM identity_mappings WHERE lid=?)
      OR lid IN (SELECT lid FROM identity_mappings WHERE pn=?) ORDER BY pn,lid,source`,
      )
      .all(jid, jid, jid, jid)
      .map((row) => ({
        pn: String(row.pn),
        lid: String(row.lid),
        source: String(row.source),
        observedAt: row.observed_at,
      }));
    const pns = new Set(evidence.map((row) => row.pn));
    const lids = new Set(evidence.map((row) => row.lid));
    const status: ContactSummary['mapping'] =
      evidence.length === 0
        ? 'unknown'
        : pns.size === 1 && lids.size === 1
          ? 'known'
          : 'conflict';
    const pn = isPn(jid)
      ? jid
      : status === 'known'
        ? (evidence[0]?.pn ?? null)
        : null;
    const lid = isLid(jid)
      ? jid
      : status === 'known'
        ? (evidence[0]?.lid ?? null)
        : null;
    const identities = new Set([
      jid,
      ...(status === 'known' && pn && lid ? [pn, lid] : []),
    ]);
    return { status, pn, lid, evidence, identities };
  }

  private recordsOf(identities: Set<string>): ContactRecord[] {
    return [...identities]
      .flatMap((id) => this.store.get<ContactRecord>('contact', id) ?? [])
      .sort(byName);
  }

  contactView(jid: string) {
    const { status, pn, lid, evidence, identities } = this.resolveMapping(jid);
    return {
      jid,
      source: 'local' as const,
      historical: true,
      phone: pn ? `+${pn.split('@')[0]}` : null,
      mapping: { status, pn, lid, evidence },
      verification: this.recipientCheck(jid) ?? {
        status: 'unknown',
        source: null,
        observedAt: null,
      },
      contacts: this.recordsOf(identities),
    };
  }

  /** A proposed pair must agree with every known edge at either endpoint. */
  hasMappingConflict(pn: string, lid: string): boolean {
    return (
      this.store
        .statement(
          'SELECT 1 FROM identity_mappings WHERE (pn=? AND lid<>?) OR (lid=? AND pn<>?) LIMIT 1',
        )
        .get(pn, lid, lid, pn) !== undefined
    );
  }

  /**
   * Observed display labels for a PN/LID chat, null for any other JID. Labels
   * come from the exact JID and, only while the PN/LID mapping is known, its
   * alias; phone only from a PN JID or a known mapping, never from LID digits.
   */
  contactSummary(jid: string): ContactSummary | null {
    if (!isPn(jid) && !isLid(jid)) return null;
    const { status, pn, identities } = this.resolveMapping(jid);
    const contacts = this.recordsOf(identities);
    return {
      phone: pn ? `+${pn.split('@')[0]}` : null,
      mapping: status,
      labels: labelFields.flatMap((field) =>
        contacts.flatMap((record) => {
          const label = record.metadata[field];
          return label
            ? [
                {
                  field,
                  value: label.value,
                  jid: record.jid,
                  source: label.source,
                  observedAt: label.observedAt,
                },
              ]
            : [];
        }),
      ),
    };
  }

  /**
   * Read-only lookup over observed contact labels and phone numbers. A LID
   * matches a phone query only through a known mapping. Results are exact
   * PN/LID JIDs to inspect, never an addressing or authorization decision.
   * SQLite selects and orders the matches; summaries are built for the
   * returned page only, so a broad query does not block the runtime.
   */
  contactSearch(query: string, limit = 20, offset = 0) {
    const text = fold(query.trim());
    const digits = /^\+?[\d\s().-]+$/.test(query.trim())
      ? query.replace(/\D/g, '')
      : '';
    const phone = digits.length >= 3 ? digits : null;
    const user = (column: string) =>
      `instr(substr(${column},1,instr(${column},'@')-1),$phone)>0`;
    // Direct matches carry their own label or PN digits. A known PN/LID pair
    // (each endpoint has exactly that one partner, as in contactView) also
    // lends them to its alias. Unknown or conflicting pairs lend nothing.
    const rows = this.store
      .statement(
        `WITH direct(jid) AS (
          SELECT id FROM values_store WHERE category='contact' AND (
            instr(contact_fold(json_extract(json,'$.metadata.name.value')),$text)>0
            OR instr(contact_fold(json_extract(json,'$.metadata.verifiedName.value')),$text)>0
            OR instr(contact_fold(json_extract(json,'$.metadata.notify.value')),$text)>0
            OR ($phone IS NOT NULL AND id GLOB '*@s.whatsapp.net' AND ${user('id')}))
          UNION SELECT pn FROM identity_mappings WHERE $phone IS NOT NULL AND ${user('pn')}
          UNION SELECT jid FROM chats WHERE $phone IS NOT NULL
            AND jid GLOB '*@s.whatsapp.net' AND ${user('jid')}
        ),
        known(pn,lid) AS (
          SELECT DISTINCT m.pn,m.lid FROM identity_mappings m
          WHERE (m.pn IN (SELECT jid FROM direct) OR m.lid IN (SELECT jid FROM direct))
          AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.pn=m.pn AND o.lid<>m.lid)
          AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.lid=m.lid AND o.pn<>m.pn)
        ),
        -- A proven person is one candidate, under the JID that names it in chats.
        candidates(jid,observed,activity) AS (
          SELECT d.jid,c.jid IS NOT NULL,COALESCE(c.activity_timestamp,0)
          FROM direct d LEFT JOIN chats c ON c.jid=d.jid
          WHERE d.jid NOT IN (SELECT pn FROM known UNION ALL SELECT lid FROM known)
          UNION ALL
          SELECT CASE WHEN ${namedByLidSql(
            'k.lid',
            'l.jid',
            `p.jid IS NOT NULL AND NOT ${pnDeletedSql('k.pn', 'k.lid')}`,
          )} THEN k.lid ELSE k.pn END,
            p.jid IS NOT NULL OR l.jid IS NOT NULL,
            MAX(COALESCE(p.activity_timestamp,0),COALESCE(l.activity_timestamp,0))
          FROM known k LEFT JOIN chats p ON p.jid=k.pn LEFT JOIN chats l ON l.jid=k.lid
        )
        SELECT jid,observed FROM candidates
        WHERE contact_jid(jid)
        ORDER BY observed DESC,activity DESC,jid COLLATE BINARY ASC
        LIMIT $limit OFFSET $offset`,
      )
      .all({ text, phone, limit, offset });
    return rows.flatMap((row) => {
      const jid = String(row.jid);
      const contact = this.contactSummary(jid);
      if (!contact) return [];
      const matchedFields: (ContactLabel['field'] | 'phone')[] = [
        ...new Set(
          contact.labels
            .filter((label) => fold(label.value).includes(text))
            .map((label) => label.field),
        ),
      ];
      if (phone !== null && contact.phone?.slice(1).includes(phone) === true)
        matchedFields.push('phone');
      const joined = this.joined(jid);
      return [
        {
          jid,
          ...(joined ? { joined } : {}),
          observedChat: Number(row.observed) === 1,
          matchedFields,
          contact,
        },
      ];
    });
  }

  chat(jid: string): Chat | undefined {
    const row = this.store
      .statement('SELECT json FROM chats WHERE jid=?')
      .get(jid);
    return row ? decode<Chat>(String(row.json)) : undefined;
  }

  /** This JID, and the other half of the same person while that is proven. */
  halves(jid: string): string[] {
    const peer = this.knownPeer(jid);
    return peer ? [jid, peer] : [jid];
  }

  /**
   * The JID that names a proven person and both halves, when the other half has
   * a row or messages. Undefined when this JID is the whole conversation.
   */
  joined(jid: string): Joined | undefined {
    const peer = this.knownPeer(jid);
    if (!peer || !(this.chat(peer) || this.hasMessages(peer))) return undefined;
    const [lid, pn] = isLid(jid) ? [jid, peer] : [peer, jid];
    const named = this.store
      .statement(
        `SELECT ${namedByLidSql(
          '?2',
          '(SELECT jid FROM chats WHERE jid=?2)',
          `EXISTS (SELECT 1 FROM chats WHERE jid=?1) AND NOT ${pnDeletedSql('?1', '?2')}`,
        )} AS lid`,
      )
      .get(pn, lid);
    return { jid: Number(named?.lid) ? lid : pn, jids: [lid, pn] };
  }

  /** The other half of a PN/LID pair while its mapping is known, else null. */
  knownPeer(jid: string): string | null {
    if (!isPn(jid) && !isLid(jid)) return null;
    const committed = !this.store.inTransaction();
    const kept = committed ? this.peers.get(jid) : undefined;
    if (kept !== undefined) return kept;
    const { status, pn, lid } = this.resolveMapping(jid);
    const peer = status !== 'known' ? null : isPn(jid) ? lid : pn;
    if (committed) {
      if (this.peers.size >= KEPT_PEERS) this.peers.clear();
      this.peers.set(jid, peer);
    }
    return peer;
  }

  hasMessages(jid: string): boolean {
    return (
      this.store
        .statement(
          `SELECT 1 FROM messages m WHERE m.jid=? AND ${notResolvedEdit} LIMIT 1`,
        )
        .get(jid) !== undefined
    );
  }
}
