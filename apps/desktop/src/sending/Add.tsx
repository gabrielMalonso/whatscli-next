import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Menu } from '../actions/Menu.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import './sending.css';

export type OnFiles = (
  files: readonly File[],
  /** As the photo, video or audio it is, or whole, as it is. */
  as: 'media' | 'document',
  /** How many folders came with them, which cannot go. */
  folders?: number,
) => void;

const choices = [
  {
    label: 'Fotos e vídeos',
    icon: 'image',
    as: 'media',
    accept: 'image/*,video/*',
  },
  { label: 'Documento', icon: 'file', as: 'document', accept: undefined },
  { label: 'Áudio', icon: 'audio', as: 'media', accept: 'audio/*' },
] as const;

/** The paper clip: asks what to attach, then for the files. The system never tells the page where they are. */
export function Add({
  label,
  disabled = false,
  onFiles,
}: {
  label: string;
  disabled?: boolean;
  onFiles: OnFiles;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<MenuPlace | null>(null);
  const chosen =
    (as: 'media' | 'document') =>
    ({ currentTarget: input }: ChangeEvent<HTMLInputElement>) => {
      const files = [...(input.files ?? [])];
      // So the same file can be chosen again.
      input.value = '';
      onFiles(files, as);
    };
  return (
    <>
      <button
        type="button"
        className="add"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={(event) => {
          const { left, top } = event.currentTarget.getBoundingClientRect();
          setAt({ x: left, y: top });
        }}
      >
        <Icon name="attach" />
      </button>
      <span ref={box} hidden>
        {choices.map(({ label, as, accept }) => (
          <input
            key={label}
            type="file"
            multiple
            accept={accept}
            aria-label={`Escolher: ${label}`}
            onChange={chosen(as)}
          />
        ))}
      </span>
      {at && (
        <Menu
          label={label}
          at={at}
          onClose={() => setAt(null)}
          items={choices.map(({ label, icon }, index) => ({
            label,
            icon,
            run: () => box.current?.querySelectorAll('input')[index]?.click(),
          }))}
        />
      )}
    </>
  );
}
