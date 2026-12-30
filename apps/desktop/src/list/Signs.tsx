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

/** One is sent, two are delivered, two in color are read. */
export function Tick({ status }: { status: number | null }) {
  if (status === null) return null;
  if (status <= 0) return <Icon name="alert" label="Não enviada" tone="bad" />;
  if (status === 1) return <Icon name="clock" label="Enviando" />;
  if (status === 2) return <Icon name="sent" label="Enviada" />;
  if (status === 3) return <Icon name="delivered" label="Entregue" />;
  return <Icon name="delivered" label="Lida" tone="read" />;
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
