import { mac } from '../conversation/typing.ts';
import type { Use } from './controls.tsx';

const command = mac ? '⌘' : 'Ctrl';
const shift = mac ? '⇧' : 'Shift';

/** Keys that are pressed together, or that do as much one as the other. */
type Keys = readonly string[];

type Shortcut = [what: string, keys: Keys, others?: Keys];

const quits: Shortcut[] = [['Sair (duas vezes)', [command, 'Q']]];

/** Only keys that the app has. Whoever changes one changes it here. */
const shortcuts = (
  enterSends: boolean,
): readonly [string, readonly Shortcut[]][] => [
  [
    'Em qualquer lugar',
    [
      ['Buscar', [command, 'K'], ['/']],
      ['Conversas', [command, '1–9']],
      ['Conversa anterior', [mac ? '⌃' : 'Ctrl', 'Tab']],
      ['Configurações', [command, ',']],
      ['Aumentar', [command, '+']],
      ['Diminuir', [command, '−']],
      ['Tamanho normal', [command, '0']],
      ['Fechar', ['Esc']],
      ...(mac ? quits : []),
    ],
  ],
  [
    'Lista',
    [
      ['Escolher', ['↑', '↓']],
      ['Abrir', ['Enter']],
      ['Espiar', ['Espaço']],
      ['Saltar', ['PgUp', 'PgDn']],
      ['Início e fim', ['Home', 'End']],
      ['Filtros', ['1–4']],
      ['Botões da conversa', ['Tab']],
      ['Menu', [shift, 'F10']],
    ],
  ],
  [
    'Barra das contas',
    [['Mudar de lugar', [mac ? '⌥' : 'Alt', '←'], [mac ? '⌥' : 'Alt', '→']]],
  ],
  [
    'Conversa',
    [
      ['Enviar', enterSends ? ['Enter'] : [command, 'Enter']],
      ['Nova linha', enterSends ? [shift, 'Enter'] : ['Enter']],
      ['Emoji', [':cora']],
      ['Cancelar a resposta', ['Esc']],
      ['Descartar o áudio', ['Esc']],
    ],
  ],
  [
    'Mensagens selecionadas',
    [
      ['Mudar de mensagem', ['↑', '↓']],
      ['Selecionar', ['Espaço']],
      ['Selecionar várias', [shift, '↑'], [shift, '↓']],
      ['Baixar', [command, 'S']],
      ['Cancelar', ['Esc']],
    ],
  ],
  [
    'Fotos e vídeos',
    [
      ['Outra foto', ['←', '→']],
      ['Aumentar a foto', [command, '+']],
      ['Diminuir a foto', [command, '−']],
      ['Foto inteira', [command, '0']],
      ['5 segundos do vídeo', ['←', '→']],
      ['Tocar ou pausar', ['Espaço']],
    ],
  ],
];

const Pressed = ({ keys }: { keys: Keys }) => (
  <span className="keys">
    {keys.map((key) => (
      <kbd key={key}>{key}</kbd>
    ))}
  </span>
);

/** Every key of the app, as the person chose that Enter is. */
export function Shortcuts({ values }: Pick<Use, 'values'>) {
  return shortcuts(values.enterSends).map(([where, rows]) => (
    <div key={where} role="group" aria-label={where}>
      <h3>{where}</h3>
      <div className="shortcuts">
        {rows.map(([what, keys, others]) => (
          <div key={what} className="option">
            <span className="named">{what}</span>
            <Pressed keys={keys} />
            {others && <Pressed keys={others} />}
          </div>
        ))}
      </div>
    </div>
  ));
}
