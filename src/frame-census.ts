import type { BinaryNode } from 'baileys';
import type { LogValue } from './diagnostics.js';

/**
 * Opt-in protocol census for diagnosing stalled sessions (WHATSCLI_FRAME_CENSUS=1).
 * It records only the envelope of each stanza: direction, tag, direct child tags and a
 * few technical attributes. Tags and values must belong to fixed protocol vocabularies and
 * counters to short numeric shapes; content, JIDs, message IDs, names and keys are dropped.
 */
export const FRAME_CENSUS_ENV = 'WHATSCLI_FRAME_CENSUS';
export const FRAME_CENSUS_LIMIT = 3000;

export type FrameRecord = Record<string, LogValue>;
export type FrameSink = (record: FrameRecord) => void;

// Closed vocabularies: a tag or value is logged only when it is one of these protocol
// terms. Anything else, including names, IDs and forged text, becomes `unknown` or is dropped,
// so the log can at worst name a protocol term that did not happen, never leak data.
const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));
const TAGS = words(`
  success failure stream:error xmlstreamend ib iq message receipt notification ack status
  call presence chatstate active add count delete device-identity digest edge_routing enc
  erid identity list meta offline offline_batch offline_preview ping pq_count privacy
  profile props remove reporting set thread_metadata tokens unified_session update
  verified_name error item items user usync key skey registration participants retry keys
  devices device picture plaintext dirty query sync collection patch available unavailable
  composing paused recording conflict replaced
`);
const VALUES: Record<string, Set<string>> = {
  type: words(`
    text media reaction poll event business contacts devices encrypt get set result error
    inactive mex msg pkmsg skmsg picture privacy_token sender status unavailable available
    read read-self played played-self retry delivery server-error account_sync w:gp2
    hist_sync peer_msg notification composing paused md disappearing_mode
  `),
  class: words(
    'message receipt notification status call presence chatstate ack',
  ),
  xmlns: words(`
    abt blocklist encrypt passive privacy w:p usync w w:stats w:profile:picture
    w:sync:app:state w:mex md status w:g2 w:biz urn:xmpp:ping disappearing_mode tos w:web
    fb:thrift_iq w:m w:b bot newsletter
  `),
};
const NUMBERS: Record<string, RegExp> = {
  code: /^\d{3}$/,
  count: /^\d{1,6}$/,
  offline: /^\d{1,3}$/,
};
// Counters the server puts on `ib` children (offline_preview, offline, offline_batch).
const IB_COUNTERS = new Set([
  'count',
  'message',
  'receipt',
  'notification',
  'appdata',
  'call',
  'status',
]);
const IB_COUNTER = /^\d{1,6}$/;
// Outbound root attributes are read only where the SDK sets them itself, and never the
// numeric fields: a root line can echo inbound values (an ack copies the message ID), so a
// forged `count='…'` could otherwise smuggle digits. `ib` children are SDK-built and keep
// their counters. Any other root, such as `presence` with the push name, is tag-only.
const OUTBOUND_ATTRS: Record<string, readonly string[]> = {
  ack: ['class', 'type'],
  receipt: ['type'],
  iq: ['type', 'xmlns'],
  message: ['type'],
};

type Shape = { tag: string; attrs: Record<string, string>; children: Shape[] };

const tagOf = (tag: string): string => (TAGS.has(tag) ? tag : 'unknown');

/** A stanza or child tag when it is a known protocol term, otherwise `unknown`. */
export const protocolTag = tagOf;

/** A `type`, `class` or `xmlns` value when it is a known protocol term, otherwise `unknown`. */
export const protocolValue = (
  field: 'type' | 'class' | 'xmlns',
  value: unknown,
): string =>
  typeof value === 'string' && VALUES[field]!.has(value) ? value : 'unknown';

function fields(attrs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, vocabulary] of Object.entries(VALUES)) {
    const value = attrs[key];
    if (typeof value === 'string' && vocabulary.has(value)) out[key] = value;
  }
  for (const [key, pattern] of Object.entries(NUMBERS)) {
    const value = attrs[key];
    if (typeof value === 'string' && pattern.test(value)) out[key] = value;
  }
  return out;
}

function counters(attrs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs))
    if (
      IB_COUNTERS.has(key) &&
      typeof value === 'string' &&
      IB_COUNTER.test(value)
    )
      out[key] = value;
  return out;
}

function describe(shape: Shape): FrameRecord {
  const record: FrameRecord = { tag: tagOf(shape.tag), ...fields(shape.attrs) };
  const children = shape.children.slice(0, 8).map((child) => {
    const attrs =
      shape.tag === 'ib' ? counters(child.attrs) : fields(child.attrs);
    const listed = Object.entries(attrs)
      .map(([key, value]) => `${key}=${value}`)
      .join(',');
    return listed ? `${tagOf(child.tag)}(${listed})` : tagOf(child.tag);
  });
  if (children.length) record.children = children.join(' ');
  if (shape.children.length > 8) record.more = shape.children.length - 8;
  return record;
}

function fromNode(node: BinaryNode, depth = 0): Shape {
  const content = node.content;
  return {
    tag: node.tag,
    attrs: node.attrs ?? {},
    children:
      depth < 1 && Array.isArray(content)
        ? content
            .filter(
              (child): child is BinaryNode => typeof child?.tag === 'string',
            )
            .map((child) => fromNode(child, depth + 1))
        : [],
  };
}

const ATTR = / ([a-z_:-]+)='([^'\n]*)'/g;

/**
 * Attributes from one serialized line. A copied value (such as an inbound message ID
 * echoed in an `ack`) can contain a quote and forge a second `key='…'`; a key seen more
 * than once is therefore dropped, and every surviving value still has to be in a vocabulary.
 */
function lineAttrs(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const repeated = new Set<string>();
  for (const [, key, value] of line.matchAll(ATTR)) {
    if (key! in attrs) repeated.add(key!);
    attrs[key!] = value!;
  }
  for (const key of repeated) delete attrs[key];
  return attrs;
}

function pick(
  attrs: Record<string, string>,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) if (key in attrs) out[key] = attrs[key]!;
  return out;
}

/**
 * Read the SDK's `xml send` trace string. The SDK does not escape attribute values or
 * text, so content can forge lines. Only the first line (the root) is trusted for its tag;
 * root attributes are read only for roots the SDK fills with protocol values, and child
 * lines only under `ib`, whose outbound children never carry user content.
 */
export function shapeFromXml(xml: string): Shape | undefined {
  const lines = xml.split('\n');
  const root = /^<([^\s/>]+)/.exec(lines[0]!);
  if (!root) return undefined;
  const tag = root[1]!;
  const shape: Shape = {
    tag,
    attrs: pick(lineAttrs(lines[0]!), OUTBOUND_ATTRS[tag] ?? []),
    children: [],
  };
  if (tag === 'ib')
    for (const line of lines.slice(1)) {
      const child = /^\t\t<([^\s/>]+)/.exec(line);
      if (child)
        shape.children.push({
          tag: child[1]!,
          attrs: lineAttrs(line),
          children: [],
        });
    }
  return shape;
}

/**
 * A bounded census: `inbound` for decoded frames, `outbound` for the SDK's send trace.
 * The budget is checked before any projection. The last line of the budget is the
 * `census-limit-reached` marker, after which `onExhausted` runs once.
 */
export function frameCensus(
  sink: FrameSink,
  limit = FRAME_CENSUS_LIMIT,
  onExhausted: () => void = () => {},
) {
  let written = 0;
  const write = (record: FrameRecord): void => {
    try {
      sink(record);
    } catch {
      /* Diagnostics never change connection handling. */
    }
  };
  const emit = (
    direction: 'in' | 'out',
    project: () => Shape | undefined,
  ): void => {
    if (written >= limit) return;
    if (written === limit - 1) {
      written++;
      write({ level: 'frame', event: 'census-limit-reached', limit });
      try {
        onExhausted();
      } catch {
        /* Diagnostics never change connection handling. */
      }
      return;
    }
    const shape = project();
    if (!shape) return;
    written++;
    write({ level: 'frame', dir: direction, ...describe(shape) });
  };
  return {
    inbound(frame: unknown): void {
      if (
        frame &&
        typeof frame === 'object' &&
        typeof (frame as BinaryNode).tag === 'string'
      )
        emit('in', () => fromNode(frame as BinaryNode));
    },
    outbound(xml: unknown): void {
      if (typeof xml === 'string') emit('out', () => shapeFromXml(xml));
    },
  };
}
