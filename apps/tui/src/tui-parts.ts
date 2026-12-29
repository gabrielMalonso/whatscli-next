import { Canvas, clip, safeText, textWidth, wrapSpans } from './tui-screen.js';
import type { Style } from './tui-screen.js';
import type { Action, Menu, MenuTarget } from './tui-types.js';

/** WhatsApp Web's dark colors, plus one for what agents sent. */
export const color = {
  panel: 0x161717,
  wall: 0x0c0e0e,
  raised: 0x242626,
  selected: 0x2e3030,
  menu: 0x323535,
  pointed: 0x454949,
  incoming: 0x242626,
  own: 0x144d37,
  agent: 0x17435c,
  agentText: 0x8fd0f0,
  text: 0xf4f5f5,
  muted: 0x9a9d9d,
  faint: 0x6b6e6e,
  line: 0x303333,
  green: 0x21c063,
  read: 0x53bdeb,
  warning: 0xf5c451,
  danger: 0xf77c8c,
};
/** Quiet background and light text pairs, as WhatsApp gives chats without a photo. */
const people: [number, number][] = [
  [0x123d2b, 0x5fd69a],
  [0x3d2b12, 0xf0b660],
  [0x3f1d2b, 0xf58fb0],
  [0x1b2f4d, 0x8ab8f5],
  [0x33234d, 0xbfa0f7],
  [0x12393d, 0x62cfd9],
  [0x43241a, 0xf79a78],
];
export const icon = {
  search: '\u{f0349}',
  sent: '\u{f012c}',
  delivered: '\u{f012d}',
  clock: '\u{f0954}',
  agent: '\u{f06a9}',
  send: '\u{f048a}',
  image: '\u{f02e9}',
  video: '\u{f0567}',
  audio: '\u{f036c}',
  file: '\u{f0219}',
  contact: '\u{f0004}',
  group: '\u{f000e}',
  blocked: '\u{f073a}',
  alert: '\u{f0026}',
  down: '\u{f0045}',
  archive: '\u{f003c}',
  unarchive: '\u{f0f73}',
  opened: '\u{f01ef}',
  unopened: '\u{f01ee}',
  place: '\u{f034e}',
  poll: '\u{f0128}',
  copy: '\u{f018f}',
  reply: '\u{f045a}',
  forward: '\u{f0496}',
  reaction: '\u{f01f2}',
  deleted: '\u{f01b4}',
  edited: '\u{f03eb}',
  pin: '\u{f0403}',
  star: '\u{f04ce}',
};

type Hit = {
  x: number;
  y: number;
  w: number;
  h: number;
  action?: Action;
  /** What a right click here is about. */
  menu?: MenuTarget;
};
type Area = 'list' | 'messages' | 'agents';
export type View = {
  canvas: Canvas;
  hits: Hit[];
  /** Columns where the wheel scrolls each area. */
  areas: { area: Area; from: number; to: number }[];
  cursor: { x: number; y: number } | null;
  shown: string[];
  pageRows: number;
  /** The menu that was drawn. */
  menu: Menu | null;
};

export type Rect = { x: number; y: number; w: number; h: number };

export function hue(jid: string): [number, number] {
  let hash = 0;
  for (const character of jid) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return people[Math.abs(hash) % people.length]!;
}

function initials(title: string): string {
  const words = title
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => /^\p{L}/u.test(word));
  return (
    words.length > 1
      ? words[0]![0]! + words.at(-1)![0]!
      : (words[0]?.slice(0, 1) ?? '')
  ).toUpperCase();
}

/** A chat nobody named shows its identifier, which must not look like a name. */
export const titleStyle = (title: string, jid: string): Style =>
  title === jid ? { fg: color.muted } : { fg: color.text, bold: true };

/** Phone numbers and unnamed chats get a figure instead of letters. */
export function avatar(
  canvas: Canvas,
  x: number,
  y: number,
  jid: string,
  title: string,
): void {
  const [bg, fg] = hue(jid);
  // Five columns by seven thirds of a row look square.
  canvas.rect(x * 2, y * 3 + 1, 10, 7, bg);
  const text =
    (title === jid ? '' : initials(title)) ||
    (jid.endsWith('@g.us') ? icon.group : icon.contact);
  canvas.text(x + (textWidth(text) > 1 ? 1 : 2), y + 1, text, {
    fg,
    bold: true,
  });
}

const two = (value: number) => String(value).padStart(2, '0');
export const clock = (date: Date) =>
  `${two(date.getHours())}:${two(date.getMinutes())}`;

function dayDistance(date: Date, now: Date): number {
  const start = (value: Date) =>
    Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return (start(now) - start(date)) / 86400000;
}

export function dayLabel(date: Date, now: Date): string {
  const days = dayDistance(date, now);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  if (days > 1 && days < 7) {
    const name = date.toLocaleDateString('pt-BR', { weekday: 'long' });
    return name[0]!.toUpperCase() + name.slice(1);
  }
  return date.toLocaleDateString('pt-BR');
}

export function listTime(timestamp: number | null, now: Date): string {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  const label = dayLabel(date, now);
  if (label === 'Hoje') return clock(date);
  return label === 'Ontem' ? label : label.toLowerCase();
}

/** Up to three lines, so a refusal is readable in a narrow window. */
export function noticeLines(text: string, width: number): string[] {
  if (!text) return [];
  const lines = wrapSpans([{ text: safeText(text) }], width).map((line) =>
    line.map((span) => span.text).join(''),
  );
  return lines.length > 3
    ? [...lines.slice(0, 2), clip(lines.slice(2).join(' '), width)]
    : lines;
}
