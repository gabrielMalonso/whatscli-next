import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { composing } from '../../conversation/typing.ts';
import { IconButton } from '../../list/IconButton.tsx';
import { Icon } from '../../list/icons.tsx';
import { leave } from '../../motion.ts';
import type { SearchView } from './search.ts';

/** Nobody looks for more, and each letter of it costs. */
const longest = 200;

function saying({ state, hits, current, isCut }: SearchView): string {
  if (state === 'idle') return '';
  if (!current) return state === 'reading' ? 'Buscando…' : 'Nada encontrado';
  const count = hits.length.toLocaleString('pt-BR');
  const at = hits.indexOf(current) + 1;
  // It can still find more.
  const more = state === 'reading' ? '…' : isCut ? '+' : '';
  return `${at.toLocaleString('pt-BR')} de ${count}${more}`;
}

/** What is looked for in the document, over its bar. */
export function Find({
  view,
  input,
  onWrite,
  onGo,
}: {
  view: SearchView;
  input: RefObject<HTMLInputElement | null>;
  onWrite: (typed: string) => void;
  onGo: (by: 1 | -1) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => input.current!.focus(), [input]);
  useLayoutEffect(() => {
    const element = bar.current!;
    const { parentElement: foot } = element;
    return () => leave(element, element.className, () => true, foot!);
  }, []);
  const steps = [
    { name: 'Resultado anterior', icon: 'back', by: -1 },
    { name: 'Próximo resultado', icon: 'forward', by: 1 },
  ] as const;
  return (
    <>
      {view.isBlank && (
        <span className="trouble" role="status">
          Este PDF não tem texto para buscar.
        </span>
      )}
      <div ref={bar} className="bar finding" role="search">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="searchbox"
          aria-label="Buscar no documento"
          placeholder="Buscar"
          autoComplete="off"
          spellCheck={false}
          maxLength={longest}
          value={view.typed}
          onChange={(event) => onWrite(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || composing(event.nativeEvent)) return;
            event.preventDefault();
            onGo(event.shiftKey ? -1 : 1);
          }}
        />
        {!view.isBlank && <span role="status">{saying(view)}</span>}
        {steps.map(({ name, icon, by }) => (
          <IconButton
            key={name}
            name={name}
            icon={icon}
            disabled={!view.current}
            // The person goes on writing.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onGo(by)}
          />
        ))}
      </div>
    </>
  );
}
