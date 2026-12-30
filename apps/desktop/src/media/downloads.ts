import type { Message } from '../conversation/message.ts';
import type { Toasts } from '../toasts/toasts.ts';
import { canRetry, isExpired, reasonOf } from './files.ts';
import type { Failed } from './files.ts';
import { inPlace } from './look.ts';
import type { InPlace } from './look.ts';
import { keyOf, saveNameOf } from './saves.ts';
import type { Saves } from './saves.ts';

/** How one is asked for: see `Saves.start`. */
type How = { reupload?: boolean; ask?: boolean };

type System = {
  /** Shows what these tickets saved, in its folder. */
  show: (tickets: readonly string[]) => Promise<void>;
  /** Asks the person for another folder. Null when they chose none. */
  choose: () => Promise<string | null>;
};

/** What can be downloaded, and what is said of it. A sticker is for its panel. */
const words: Partial<Record<InPlace, [done: string, going: string]>> = {
  photo: ['Foto baixada', 'Baixando a foto…'],
  video: ['Vídeo baixado', 'Baixando o vídeo…'],
  audio: ['Áudio baixado', 'Baixando o áudio…'],
  document: ['Documento baixado', 'Baixando o documento…'],
};
const wordsOf = (message: Message) => {
  const kind = inPlace(message);
  return (kind && words[kind]) ?? null;
};
export const downloadable = (message: Message): boolean =>
  wordsOf(message) !== null;

/** Most files are here sooner, and then it is only said that they are. */
const slow = 1000;

/** Files that go to the disk, and what the app says of each one. */
export class Downloads {
  /** Takes back what was said of the last try of each message. */
  private readonly said = new Map<string, () => void>();
  private readonly saves: Saves;
  private readonly toasts: Toasts;
  private readonly system: System;

  constructor(saves: Saves, toasts: Toasts, system: System) {
    this.saves = saves;
    this.toasts = toasts;
    this.system = system;
  }

  readonly start = async (
    account: string,
    message: Message,
    how?: How,
  ): Promise<void> => {
    const { saves, toasts, system } = this;
    const [done, going] = wordsOf(message) ?? ['', ''];
    if (!done || saves.isGoing(account, message)) return;
    const key = keyOf(account, message);
    this.said.get(key)?.();
    this.said.delete(key);
    let arrive = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isComing = () => saves.get(account, message)?.state === 'saving';
    // From when it is on its way: before that the system can be asking for a place.
    const unwatch = saves.subscribe(() => {
      if (timer !== undefined || !isComing()) return;
      timer = setTimeout(() => {
        if (!isComing()) return;
        const run = () => saves.cancel(account, message);
        const action = { label: 'Cancelar', run };
        arrive = toasts.say({ account, kind: 'busy', text: going, action });
      }, slow);
    });
    const name = saveNameOf(message);
    const ended = await saves.start(account, message, name, how);
    unwatch();
    clearTimeout(timer);
    arrive();
    if (ended?.state === 'failed')
      this.said.set(key, this.fail(account, message, ended));
    if (ended?.state !== 'saved') return;
    const run = () =>
      void system.show([ended.ticket]).catch(() => {
        const text = 'Não foi possível mostrar o arquivo.';
        toasts.say({ account, kind: 'error', text });
      });
    const action = { label: 'Mostrar', full: 'Mostrar na pasta', run };
    toasts.done({ account, text: done, name, action });
  };

  private fail(account: string, message: Message, failed: Failed): () => void {
    const again = (how?: How) => void this.start(account, message, how);
    const reupload = isExpired(failed);
    const elsewhere = async () => {
      // Without another folder what was said is still so.
      const chosen = await this.system.choose().catch(() => null);
      if (chosen === null)
        this.said.set(
          keyOf(account, message),
          this.fail(account, message, failed),
        );
      else again();
    };
    const action =
      failed.code === 'SAVE_FOLDER'
        ? { label: 'Mudar pasta', run: () => void elsewhere() }
        : {
            label: reupload ? 'Pedir ao celular' : 'Tentar de novo',
            run: () => again({ reupload }),
          };
    return this.toasts.say({
      account,
      kind: 'error',
      text: reasonOf(failed),
      name: saveNameOf(message),
      action: canRetry(failed) ? action : undefined,
    });
  }
}
