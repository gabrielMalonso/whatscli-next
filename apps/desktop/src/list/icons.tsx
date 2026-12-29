import type { MediaIcon } from './kinds.ts';

const paths = {
  all: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  image: 'M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3M10.5 6h.01',
  video: 'M2 4h8v8H2zM10 7l4-2v6l-4-2',
  audio: 'M6 2h4v7H6zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2',
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  person: 'M8 2.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5M3 14c0-6 10-6 10 0',
  group:
    'M6 3.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4M2 13c0-5 8-5 8 0M10.5 4a2 2 0 0 1 0 3.5M11.5 9.5c1.7.4 2.5 1.6 2.5 3.5',
  place: 'M8 14S3.5 9.5 3.5 6.5a4.5 4.5 0 0 1 9 0C12.5 9.5 8 14 8 14M8 6.5h.01',
  poll: 'M3 14V8M8 14V3M13 14V6',
  blocked: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11M4 4l8 8',
  agent: 'M3 6h10v7H3zM8 6V3M6 9h.01M10 9h.01M1 8v3M15 8v3',
  sent: 'M4 8.5 6.5 11 12 5',
  delivered: 'M1.5 8.5 4 11l5.5-6M7.5 10l1 1L14 5',
  clock: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11M8 5v3.5l2 1',
  alert: 'M8 2 15 14H1zM8 6.5v3.5M8 12h.01',
  info: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11M8 7.5v3M8 5.2h.01',
  archive: 'M2 3h12v3H2zM3 6v8h10V6M6.5 9h3',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9M10.5 10.5 14 14',
  close: 'M4 4l8 8M12 4l-8 8',
  down: 'M8 3v10M3.8 8.8 8 13l4.2-4.2',
  back: 'M10 3 5 8l5 5',
  send: 'M3.333 8l4.667 -4.667 4.667 4.667M8 12.667V3.333',
  menu: 'M4 6l4 4 4-4',
  options:
    'M8 3a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1M8 7.5a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1M8 12a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1',
  attach:
    'M10.667 4l-5.609 5.724a1.333 1.333 0 0 0 1.886 1.886l5.609 -5.724a2.667 2.667 0 1 0 -3.771 -3.771l-5.586 5.701a4 4 0 1 0 5.657 5.657l5.586 -5.701',
  copy: 'M6 6h7v7H6zM10 6V3H3v7h3',
  opened: 'M2 3h12v8H8l-3 3v-3H2zM5.5 7 7.5 9l3-4',
  unopened: 'M2 3h12v8H8l-3 3v-3H2zM8 7h.01',
  unarchive: 'M2 3h12v3H2zM3 6v8h10V6M8 12V8M6 10l2-2 2 2',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9M7 7v4M9 7v4',
  key: 'M10.5 2.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6M8.4 7.6 3 13M4.5 11.5l2 2',
  reply: 'M6.5 4 3 7.5 6.5 11M3 7.5h6a4 4 0 0 1 4 4V13',
  star: 'M8 2l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.8l-3.8 2 .7-4.3-3.1-3 4.3-.6z',
  unstar:
    'M8 2l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.8l-3.8 2 .7-4.3-3.1-3 4.3-.6zM2 2l12 12',
  pin: 'M5.5 2h5M6.5 2v4.5L4 9.5h8L9.5 6.5V2M8 9.5V14',
  unpin: 'M5.5 2h5M6.5 4v2.5L4 9.5h5.5M9.5 2v4.5l1 1.2M8 9.5V14M2.5 2.5l11 11',
  bell: 'M4 11V7a4 4 0 0 1 8 0v4M2.5 11h11M6.8 13.5h2.4',
  muted:
    'M4 11V7a4 4 0 0 1 .5-1.9M6.3 3.4A4 4 0 0 1 12 7v2M2.5 11h8.5M6.8 13.5h2.4M2.5 2.5l11 11',
  gear: 'M8 3.8a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4M8 6.4a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4',
  look: 'M8 2.5a5.5 5.5 0 1 0 0 11c1.4 0 1-1.4.6-2-.5-.9.1-2 1.2-2h1.7c1.2 0 2-.8 2-2C13.5 4.6 11 2.5 8 2.5M5.3 7h.01M7 5h.01M10 5.3h.01',
  rows: 'M2.5 3h11v4h-11zM2.5 9h11v4h-11z',
  sound: 'M2.5 6v4H5l3.5 3V3L5 6zM11 6a3 3 0 0 1 0 4M12.8 4a6 6 0 0 1 0 8',
  moon: 'M13 9.5A5.5 5.5 0 1 1 6.5 3 4.5 4.5 0 0 0 13 9.5',
  keys: 'M1.5 4h13v8h-13zM4 6.5h.01M6.7 6.5h.01M9.3 6.5h.01M12 6.5h.01M5 9.5h6',
  chat: 'M2 3h12v8H8l-3 3v-3H2z',
  share: 'M9.5 4 13 7.5 9.5 11M13 7.5H7a4 4 0 0 0-4 4V13',
  forward: 'M6 3l5 5-5 5',
  edit: 'M3 13l.8-3.2L10.5 3 13 5.5 6.2 12.2zM9 4.5 11.5 7',
  save: 'M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10',
  play: 'M4 2.5v11L13 8z',
  pause: 'M4 3h2.5v10H4zM9.5 3H12v10H9.5z',
  song: 'M6 12V3l7-1v9M6 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M13 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
} satisfies Record<MediaIcon | (string & {}), string>;

export type IconName = keyof typeof paths;

/** A line drawing in the color of the text around it. With a label, it says something. */
export function Icon({
  name,
  label,
  tone = '',
}: {
  name: IconName;
  label?: string;
  tone?: string;
}) {
  return (
    <svg
      className={`icon ${tone}`}
      viewBox="0 0 16 16"
      {...(label
        ? { role: 'img', 'aria-label': label }
        : { 'aria-hidden': true })}
    >
      <path d={paths[name]} />
    </svg>
  );
}
