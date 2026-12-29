import type { Files as Some } from './previews.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';

/** An icon at the end of a row, with its name under the mouse. */
export function Sign({
  icon,
  label,
  tone,
  count = '',
}: {
  icon: IconName;
  label: string;
  tone?: string;
  count?: string;
}) {
  return (
    <span className="fact" role="img" aria-label={label} title={label}>
      <Icon name={icon} {...(tone && { tone })} />
      {count}
    </span>
  );
}

const names = {
  image: ['foto', 'fotos'],
  video: ['vídeo', 'vídeos'],
  audio: ['áudio', 'áudios'],
  file: ['documento', 'documentos'],
} as const;
const kinds = ['image', 'video', 'audio', 'file'] as const;
const inWords = new Intl.ListFormat('pt-BR');

/** What a person sent since the last answer. More than two types share one sign. */
export function Files({ files: { counts, more } }: { files: Some }) {
  const found = kinds.flatMap((kind) => {
    const count = counts[kind];
    return count ? [{ kind, count, name: names[kind][count > 1 ? 1 : 0] }] : [];
  });
  const sign = (some: typeof found, icon: IconName) => {
    const count = some.reduce((sum, one) => sum + one.count, 0);
    const label = inWords.format(
      some.map(({ count, name }) => `${count} ${name}`),
    );
    return (
      <Sign
        key={icon}
        icon={icon}
        label={more ? `${label} ou mais` : label}
        count={more ? `${count}+` : count > 1 ? `${count}` : ''}
      />
    );
  };
  return found.length > 2
    ? sign(found, 'file')
    : found.map((one) => sign([one], one.kind));
}
