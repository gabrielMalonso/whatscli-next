import type { BinaryNode } from 'baileys';
import type { LogValue } from './diagnostics.js';

/**
 * Temporary protocol census for diagnosing stalled sessions (WHATSCLI_FRAME_CENSUS=1).
 * It records only the envelope of each stanza: direction, tag, child tags and a fixed
 * allowlist of technical attributes. Content, JIDs, message IDs and keys are never read out.
 */
export const FRAME_CENSUS_ENV = 'WHATSCLI_FRAME_CENSUS';
export const FRAME_CENSUS_LIMIT = 3000;

export type FrameRecord = Record<string, LogValue>;
export type FrameSink = (record: FrameRecord) => void;

const SAFE_ATTRS = ['type', 'class', 'xmlns', 'count', 'offline', 'code'];
const SAFE_VALUE = /^[A-Za-z0-9_.:-]{1,40}$/;
const NUMERIC = /^\d{1,12}$/;
const TAG = /^[A-Za-z0-9_:-]{1,40}$/;

type Shape = { tag: string; attrs: Record<string, string>; children: Shape[] };

function safeAttrs(
  attrs: Record<string, string>,
  numericToo: boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value !== 'string') continue;
    if (
      SAFE_ATTRS.includes(key)
        ? SAFE_VALUE.test(value)
        : numericToo && NUMERIC.test(value)
    )
      out[key] = value;
  }
  return out;
}

function describe(shape: Shape): FrameRecord {
  const record: FrameRecord = {
    tag: TAG.test(shape.tag) ? shape.tag : 'unknown',
  };
  for (const [key, value] of Object.entries(safeAttrs(shape.attrs, false)))
    record[key] = value;
  const children = shape.children.slice(0, 8).map((child) => {
    // `ib` children carry counters (offline_preview, offline); keep numeric attributes there.
    const attrs = safeAttrs(child.attrs, shape.tag === 'ib');
    const listed = Object.entries(attrs)
      .map(([key, value]) => `${key}=${value}`)
      .join(',');
    const tag = TAG.test(child.tag) ? child.tag : 'unknown';
    return listed ? `${tag}(${listed})` : tag;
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

/**
 * Parse the SDK's `xml send` trace string: one element per line, nesting by leading tabs.
 * The SDK indents direct children by two tabs. Only the root and its direct children
 * are read; text, binary and deeper lines are ignored.
 */
export function shapeFromXml(xml: string): Shape | undefined {
  let root: Shape | undefined;
  for (const line of xml.split('\n')) {
    const match =
      /^(\t*)<([A-Za-z0-9_:-]+)((?: [A-Za-z0-9_:-]+='[^']*')*)\s*\/?>?$/.exec(
        line,
      );
    if (!match) continue;
    const depth = match[1]!.length;
    const attrs: Record<string, string> = {};
    for (const [, key, value] of match[3]!.matchAll(
      / ([A-Za-z0-9_:-]+)='([^']*)'/g,
    ))
      attrs[key!] = value!;
    const shape = { tag: match[2]!, attrs, children: [] };
    if (depth === 0 && !root) root = shape;
    else if (depth === 2 && root) root.children.push(shape);
  }
  return root;
}

/** A bounded census: `inbound` for decoded frames, `outbound` for the SDK's send trace. */
export function frameCensus(sink: FrameSink, limit = FRAME_CENSUS_LIMIT) {
  let written = 0;
  const emit = (direction: 'in' | 'out', shape: Shape | undefined): void => {
    if (!shape || written > limit) return;
    written++;
    try {
      sink(
        written > limit
          ? { level: 'frame', event: 'census-limit-reached', limit }
          : { level: 'frame', dir: direction, ...describe(shape) },
      );
    } catch {
      /* Diagnostics never change connection handling. */
    }
  };
  return {
    inbound(frame: unknown): void {
      if (
        frame &&
        typeof frame === 'object' &&
        typeof (frame as BinaryNode).tag === 'string'
      )
        emit('in', fromNode(frame as BinaryNode));
    },
    outbound(xml: unknown): void {
      if (typeof xml === 'string') emit('out', shapeFromXml(xml));
    },
  };
}
