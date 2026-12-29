import type { AccountView } from '../accounts.ts';
import { mac } from '../conversation/typing.ts';
import { Icon } from '../list/icons.tsx';
import type { Lists } from '../list/lists.ts';
import type { Mutes } from '../muting/mutes.ts';
import { Switch } from './controls.tsx';
import type { Use } from './controls.tsx';
import { MutedChats } from './Muted.tsx';
import { Quiet } from './Quiet.tsx';
import './notifying.css';

/** A notification as it would come now. Always the same invented people, never a chat. */
function Sample({ values: { notify, text, sound, groups } }: Use) {
  const [tone, letters, title, says] = groups
    ? ['tone-4', 'CB', 'Clube do Balão', 'Baronesa: levo duas cordas azuis']
    : ['tone-1', 'CC', 'Capitão Cenoura', 'A loja fecha que horas?'];
  return (
    <div className="stage" role="img" aria-label="Amostra de uma notificação">
      <div className={notify ? 'news' : 'news none'}>
        <span className={`avatar ${tone}`}>{letters}</span>
        <strong>{title}</strong>
        <small>agora</small>
        <p>{text ? says : 'Nova mensagem'}</p>
      </div>
      <Icon name="sound" tone={notify && sound ? '' : 'none'} />
    </div>
  );
}

/** What notifies, and when. */
export function Notifying({
  mutes,
  views,
  lists,
  ...use
}: Use & { mutes: Mutes; views: readonly AccountView[]; lists: Lists }) {
  const { values } = use;
  const disabled = !values.notify;
  return (
    <>
      {!mac && <p className="aside">Só no macOS, por enquanto.</p>}
      <Sample {...use} />
      <Switch
        {...use}
        name="notify"
        icon="bell"
        label="Notificações"
        full="Notificações neste computador"
      />
      <div className={disabled ? 'dimmed' : undefined}>
        <Switch
          {...use}
          name="text"
          icon="chat"
          label="Mostrar o texto"
          full="Mostrar o texto da mensagem"
          disabled={disabled}
        />
        <Switch
          {...use}
          name="groups"
          icon="group"
          label="Grupos"
          full="Notificações de grupos"
          disabled={disabled}
        />
        <Switch
          {...use}
          name="sound"
          icon="sound"
          label="Som ao receber"
          disabled={disabled}
        />
      </div>
      <Switch {...use} name="soundSent" icon="send" label="Som ao enviar" />
      <h3>Silêncio</h3>
      <div className={disabled ? 'dimmed' : undefined}>
        <Switch
          {...use}
          name="quiet"
          icon="moon"
          label="Todo dia"
          full="Silêncio todo dia"
          disabled={disabled}
        />
        <Quiet {...use} off={disabled || !values.quiet} />
      </div>
      <MutedChats mutes={mutes} views={views} lists={lists} />
    </>
  );
}
