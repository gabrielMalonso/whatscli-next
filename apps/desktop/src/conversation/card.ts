import { record as fields } from '../json.ts';
import { list, number, text as string } from '../list/rows.ts';
import { oneLine } from '../list/text.ts';
import { addressOf } from './link.ts';

/** What the bubble draws besides words, all of it from the message: nothing was visited. */
export type Card =
  | {
      kind: 'link';
      address: string;
      title: string;
      about: string;
      /** The site that opens, not what the sender calls it. */
      end: string;
      thumbnail: string | null;
    }
  | {
      kind: 'place';
      /** Of the map, made here from the point: the sender has no say in it. */
      address: string;
      title: string;
      about: string;
      end: string;
      caption: string;
      thumbnail: string | null;
    }
  | {
      kind: 'poll';
      question: string;
      options: string[];
      multiple: boolean;
      /** It has more options than these. */
      more: boolean;
    };

const line = (value: unknown): string => oneLine(string(value) ?? '');

function linkOf(preview: Record<string, unknown>): Card | null {
  const written = string(preview.url) ?? '';
  const address = addressOf(
    /^https?:\/\//i.test(written) ? written : `https://${written}`,
  );
  if (address === null) return null;
  const site = new URL(address).hostname;
  return {
    kind: 'link',
    address,
    title: line(preview.title) || site,
    about: line(preview.description),
    end: site,
    thumbnail: string(preview.thumbnail),
  };
}

/** To some centimeters, and never in the form `1e-7`. */
const degrees = (value: number): number => Number(value.toFixed(6));

function placeOf(place: Record<string, unknown>): Card | null {
  const latitude = number(place.latitude);
  const longitude = number(place.longitude);
  if (latitude === null || longitude === null) return null;
  const live = place.live === true;
  const [name, address] = [line(place.name), line(place.address)];
  return {
    kind: 'place',
    address: `https://www.google.com/maps?q=${degrees(latitude)},${degrees(longitude)}`,
    title:
      name || address || (live ? 'Localização em tempo real' : 'Localização'),
    about: name && address !== name ? address : '',
    end: live
      ? 'Um ponto do caminho · Abrir no Google Maps'
      : 'Abrir no Google Maps',
    caption: string(place.caption) ?? '',
    thumbnail: string(place.thumbnail),
  };
}

/** The card of a row, or null when the message, or an older runtime, brings none. */
export function cardOf(row: Record<string, unknown>): Card | null {
  const link = fields(row.linkPreview);
  if (link) return linkOf(link);
  const place = fields(row.location);
  if (place) return placeOf(place);
  const poll = fields(row.poll);
  const question = line(poll?.question);
  return poll && question
    ? {
        kind: 'poll',
        question,
        options: list(poll.options).map(line).filter(Boolean),
        multiple: poll.multiple === true,
        more: poll.truncated === true,
      }
    : null;
}
