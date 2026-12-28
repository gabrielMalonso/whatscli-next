import type { MediaIcon } from './message.ts';

const paths = {
  sent: 'M3 8.5 6.5 12 13 4.5',
  delivered: 'M1 8.5 4.5 12 11 4.5M7.5 11 8.5 12 15 4.5',
  waiting: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM8 4.8V8l2.2 1.4',
  failed: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM8 4.8v4M8 10.6v.6',
  blocked: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM3.8 3.8l8.4 8.4',
  down: 'M8 3v10M3.8 8.8 8 13l4.2-4.2',
  image: 'M2 3h12v10H2ZM2.5 12 6 8l2.5 2.8L10.5 9l3 3M10.6 5.6v.8',
  video: 'M1.5 4h9v8h-9ZM10.5 7l4-2.2v6.4l-4-2.2',
  audio: 'M6 2.5h4v6H6ZM3.8 7.5c0 2.6 1.7 4 4.2 4s4.2-1.4 4.2-4M8 11.5V14',
  file: 'M3.5 1.5h6l3 3v10h-9ZM9 2v3h3M5.5 8h5M5.5 10.5h5',
  contact:
    'M8 2.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6ZM2.5 14c.4-3 2.4-4.4 5.5-4.4s5.1 1.4 5.5 4.4Z',
  place:
    'M8 14.5C5 11 3.5 8.8 3.5 6.5a4.5 4.5 0 0 1 9 0c0 2.3-1.5 4.5-4.5 8ZM8 5v3',
  poll: 'M2 4h12M2 8h8M2 12h5',
} satisfies Record<MediaIcon | string, string>;
export type IconName = keyof typeof paths;

/** Drawn here, so the window loads nothing. A label is for what no other text says. */
export const Icon = ({ name, label }: { name: IconName; label?: string }) => (
  <svg
    className="icon"
    viewBox="0 0 16 16"
    {...(label
      ? { role: 'img', 'aria-label': label }
      : { 'aria-hidden': true })}
  >
    {label && <title>{label}</title>}
    <path d={paths[name]} />
  </svg>
);
