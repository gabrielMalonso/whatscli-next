import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Menu } from '../actions/Menu.tsx';
import type { MenuPlace } from '../actions/Menu.tsx';
import { Icon } from '../list/icons.tsx';
import './sending.css';

export type OnFiles = (
  files: readonly File[],
  as: 'photo' | 'document',
) => void;

/** The "+": asks what to attach, then for the files. The system never tells the page where they are. */
export function Add({
  label,
  disabled = false,
  onFiles,
}: {
  label: string;
  disabled?: boolean;
  onFiles: OnFiles;
}) {
  const photos = useRef<HTMLInputElement>(null);
  const documents = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState<MenuPlace | null>(null);
  const chosen =
    (as: 'photo' | 'document') =>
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
        aria-haspopup="menu"
        disabled={disabled}
        onClick={(event) => {
          const { left, top } = event.currentTarget.getBoundingClientRect();
          setAt({ x: left, y: top });
        }}
      >
        <Icon name="add" />
      </button>
      <input
        ref={photos}
        type="file"
        multiple
        hidden
        accept="image/*"
        aria-label="Escolher fotos"
        onChange={chosen('photo')}
      />
      <input
        ref={documents}
        type="file"
        multiple
        hidden
        aria-label="Escolher documentos"
        onChange={chosen('document')}
      />
      {at && (
        <Menu
          label={label}
          at={at}
          onClose={() => setAt(null)}
          items={[
            {
              label: 'Fotos',
              icon: 'image',
              run: () => photos.current?.click(),
            },
            {
              label: 'Documento',
              icon: 'file',
              run: () => documents.current?.click(),
            },
          ]}
        />
      )}
    </>
  );
}
