import type { MediaInfo, Message } from '../conversation/message.ts';
import { kindOf } from '../conversation/message.ts';
import { oneLine } from '../list/text.ts';

/** What a message shows in place, instead of a line of words. */
export type InPlace = 'photo' | 'sticker' | 'audio' | 'video' | 'document';

export function inPlace(message: Message): InPlace | null {
  const { media, id, deletion, contentType } = message;
  if (!media || id === null || deletion || media.viewOnce) return null;
  switch (contentType) {
    case 'imageMessage':
      return 'photo';
    case 'stickerMessage':
      return 'sticker';
    case 'audioMessage':
      return 'audio';
    case 'videoMessage':
    case 'ptvMessage':
      return 'video';
    case 'documentMessage':
      return 'document';
    default:
      return null;
  }
}

export type Size = { width: number | null; height: number | null };

/** Width over height, within what still looks like a photo in a conversation. */
export function ratioOf({ width, height }: Size): number {
  return width && height ? Math.min(2, Math.max(0.5, width / height)) : 1;
}

type Box = { left: number; top: number; width: number; height: number };

/**
 * How a large photo looks when it stands exactly over a small one of the same message: as large as
 * needed to fill it, and cut where the small one is, with its corners. From its upper left corner.
 */
export function boxOf(
  small: Box,
  radius: number,
  large: Box,
): { transform: string; clipPath: string } {
  const scale = Math.max(
    small.width / large.width,
    small.height / large.height,
  );
  const x = small.left + (small.width - large.width * scale) / 2 - large.left;
  const y = small.top + (small.height - large.height * scale) / 2 - large.top;
  // In its own measures, before it is scaled.
  const side = (large.width - small.width / scale) / 2;
  const above = (large.height - small.height / scale) / 2;
  return {
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
    clipPath: `inset(${above}px ${side}px round ${radius / scale}px)`,
  };
}

/** Whether it says it is a PDF. Its first bytes decide, once it is here. */
export const isPdf = ({ mimetype, fileName }: MediaInfo): boolean =>
  /^application\/pdf\b/i.test(mimetype ?? '') ||
  /\.pdf\s*$/i.test(fileName ?? '');

/** Whether it says it is a photo of a type that opens here. Its first bytes decide, as well. */
export const isPicture = (media: MediaInfo): boolean =>
  !isPdf(media) &&
  (/^image\/(jpeg|png|webp|gif)\b/i.test(media.mimetype ?? '') ||
    /\.(jpe?g|png|webp|gif)\s*$/i.test(media.fileName ?? ''));

/** The same for a video. Whether this system can play it, only its player knows. */
export const isFilm = (media: MediaInfo): boolean =>
  !isPdf(media) &&
  (/^video\/(mp4|webm|quicktime)\b/i.test(media.mimetype ?? '') ||
    /\.(mp4|webm|mov)\s*$/i.test(media.fileName ?? ''));

/** What opens over the app as a photo or a video, also one that was sent as a document. */
export function sightOf(message: Message): 'photo' | 'video' | null {
  const shows = inPlace(message);
  if (shows === 'document')
    return isPicture(message.media!)
      ? 'photo'
      : isFilm(message.media!)
        ? 'video'
        : null;
  return shows === 'photo' || shows === 'video' ? shows : null;
}

/** How a name ends. The number in "Ata 12.03" is not the end of a file. */
const ending = /\.(?!\d+$)([a-z\d]{1,16})$/i;

/**
 * How a file of plain text opens over the app. How its name ends decides, and the declared type only
 * without that: HTML, SVG and XML are text too, and do not open. The Rust side then looks at its bytes.
 */
export function plainOf(media: MediaInfo): 'text' | 'table' | null {
  const end = ending.exec(fileNameOf(media))?.[1]?.toLowerCase();
  const type = media.mimetype ?? '';
  if (end ? /^(csv|tsv)$/.test(end) : /^text\/(csv|tab-sep)/i.test(type))
    return 'table';
  return (
    end ? /^(txt|md)$/.test(end) : /^text\/(plain|markdown)\b/i.test(type)
  )
    ? 'text'
    : null;
}

/** Whether a document opens over the app. Any other only downloads. */
export const opensHere = (media: MediaInfo): boolean =>
  isPdf(media) || isPicture(media) || isFilm(media) || plainOf(media) !== null;

const kinds = {
  pdf: 'pdf',
  text: 'doc docx odt rtf txt md pages',
  sheet: 'xls xlsx ods csv tsv numbers',
  slides: 'ppt pptx pps ppsx odp key',
  archive: 'zip rar 7z gz tgz tar bz2 xz',
  image: 'jpg jpeg png gif webp heic tif tiff bmp svg',
};
export type PaperKind = keyof typeof kinds | 'other';
const kindOfEnd = new Map(
  Object.entries(kinds).flatMap(([kind, ends]) =>
    ends.split(' ').map((end) => [end, kind as PaperKind]),
  ),
);
/** In this order: the types of Office all say "officedocument". */
const kindsOfType: readonly [type: RegExp, kind: PaperKind][] = [
  [/^application\/pdf\b/i, 'pdf'],
  [/^image\//i, 'image'],
  [/spreadsheet|excel|csv/i, 'sheet'],
  [/presentation|powerpoint/i, 'slides'],
  [
    /wordprocessing|msword|opendocument\.text|rtf|^text\/(plain|markdown)/i,
    'text',
  ],
  [/\b(x-)?(zip|rar|7z|tar|gzip|bzip2)\b/i, 'archive'],
];

/**
 * The declared name, without what is left out when it is saved (`file_name` in
 * `crates/bridge/src/saved.rs`): otherwise it could seem to end as another file. The middle of an
 * endless one is left out, never its end.
 */
export function fileNameOf({ fileName }: MediaInfo): string {
  const seen = (fileName ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\u2065\u{e0000}-\u{e007f}]/gu, '')
    .replace(/[. ]+$/, '');
  const letters = Array.from(oneLine(seen));
  return letters.length > 255
    ? `${letters.slice(0, 200).join('')}…${letters.slice(-50).join('')}`
    : letters.join('') || 'Documento';
}

/**
 * How a file looks before it is here, all of it said by the sender. `label` is how its name
 * ends, because that is what a saved file opens as. The name leaves it out only when nothing is
 * lost: the app knows that end, the declared type agrees, and what is left does not end as
 * another file. So `conta.pdf.exe` stays whole.
 */
export function paperOf(media: MediaInfo): {
  kind: PaperKind;
  label: string;
  name: string;
} {
  const whole = fileNameOf(media);
  const type = media.mimetype ?? '';
  const said = kindsOfType.find(([known]) => known.test(type))?.[1];
  const end = ending.exec(whole)?.[1];
  if (!end)
    return {
      kind: said ?? 'other',
      label: said === 'pdf' ? 'PDF' : '',
      name: whole,
    };
  const kind = kindOfEnd.get(end.toLowerCase()) ?? 'other';
  const start = whole.slice(0, -end.length - 1).trimEnd();
  const agrees = !type || /\boctet-stream\b/i.test(type) || said === kind;
  const plain = kind !== 'other' && agrees && start && !ending.test(start);
  return {
    kind,
    label:
      end.length > 5 ? `${end.slice(0, 4).toUpperCase()}…` : end.toUpperCase(),
    name: plain ? start : whole,
  };
}

/** The levels that came with an audio, from 0 to 1. None when it has no waveform. */
export function levelsOf(waveform: string | null): number[] {
  let bytes = '';
  try {
    bytes = atob(waveform ?? '');
  } catch {
    // Said by the sender: anything can be there.
  }
  const levels = Array.from(bytes, (byte) => byte.charCodeAt(0));
  const top = Math.max(1, ...levels);
  return levels.map((level) => level / top);
}

/** Minutes and seconds, as WhatsApp writes the length of an audio. */
export function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** The voice message right after this one, from messages newest first. */
export function voiceAfter(
  messages: readonly Message[],
  key: string,
): Message | null {
  const at = messages.findIndex((message) => message.key === key);
  const next = messages
    .slice(0, Math.max(0, at))
    .findLast((message) => kindOf(message) !== 'hidden');
  return next && inPlace(next) === 'audio' && next.media?.voice ? next : null;
}
