import type { Message } from '../conversation/message.ts';
import type { Toasts } from '../toasts/toasts.ts';
import { canRetry, isExpired, reasonOf } from './files.ts';
import type { Failed } from './files.ts';
import { inPlace } from './look.ts';
import type { InPlace } from './look.ts';
import { keyOf, saveNameOf } from './saves.ts';
import type { How, Saves } from './saves.ts';

type System = {
  /** Shows what these tickets saved, in its folder. */
  show: (tickets: readonly string[]) => Promise<void>;
  /** Asks the person for another folder. Null when they chose none. */
  choose: () => Promise<string | null>;
  /**
   * Asks once for the folder of several, with `ask` or if the settings say so. True when the ticket
   * names it, false for that of the downloads, and null when the person gave up.
   */
  place: (ticket: string, ask: boolean) => Promise<boolean | null>;
  /** Whether files wait for their turn, which would be lost with the app. */
  hold: (waits: boolean) => void;
};

/** Several that were asked for together, also once some of them are tried again. */
type Together = {
  account: string;
  /** Still to come, oldest first. */
  left: readonly Message[];
  total: number;
  /** Of those that are saved. */
  tickets: string[];
  ask: boolean;
  /** The ticket of the folder that was chosen for them, null for the downloads. Not asked again. */
  folder?: string | null | undefined;
  /** What nothing can bring any more. */
  lost: number;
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

const files = ({ tickets: { length }, total, lost }: Together) =>
  lost
    ? `${length} de ${total} arquivos baixados`
    : length === 1
      ? '1 arquivo baixado'
      : `${length} arquivos baixados`;

/** Most files are here sooner, and then it is only said that they are. */
const slow = 1000;

/** Files that go to the disk, and what the app says of each one. */
export class Downloads {
  /** Takes back what was said of the last try of each message. */
  private readonly said = new Map<string, () => void>();
  private readonly saves: Saves;
  private readonly toasts: Toasts;
  private readonly system: System;
  /** Those that have files waiting for their turn. */
  private readonly waiting = new Set<Together>();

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
    const { saves, toasts } = this;
    const [done, going] = wordsOf(message) ?? ['', ''];
    if (!done || saves.isGoing(account, message)) return;
    const key = keyOf(account, message);
    this.forget(account, message);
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
    const action = this.showing(account, [ended.ticket]);
    toasts.done({ account, text: done, name, action });
  };

  /** Its new try makes old what was said of it. */
  private forget(account: string, message: Message): void {
    const key = keyOf(account, message);
    this.said.get(key)?.();
    this.said.delete(key);
  }

  private showing(account: string, tickets: readonly string[]) {
    const run = () =>
      void this.system.show(tickets).catch(() => {
        const text = 'Não foi possível mostrar o arquivo.';
        this.toasts.say({ account, kind: 'error', text });
      });
    return { label: 'Mostrar', full: 'Mostrar na pasta', run };
  }

  /** What can be downloaded of these, oldest first, one at a time, and said together. */
  readonly startAll = async (
    account: string,
    messages: readonly Message[],
    { ask = false }: How = {},
  ): Promise<void> => {
    const left = messages.filter(
      (one) => downloadable(one) && !this.saves.isGoing(account, one),
    );
    if (left.length === 1) return this.start(account, left[0]!, { ask });
    if (!left.length) return;
    const total = left.length;
    await this.goOn({ account, left, total, tickets: [], ask, lost: 0 });
  };

  /** `giveUp` is for who chooses no folder. */
  private async goOn(
    all: Together,
    reupload = false,
    giveUp = () => {},
  ): Promise<void> {
    const { saves, toasts, system } = this;
    const { account, left, total, tickets } = all;
    // Also when it is the downloads: the settings can ask for a place since.
    if (!all.folder) {
      const folder = crypto.randomUUID();
      const chosen = await system.place(folder, all.ask).catch(() => null);
      if (chosen === null) return giveUp();
      all.folder = chosen ? folder : null;
    }
    const how = { reupload, folder: all.folder };
    let at = 0;
    let stopped = false;
    const words = () => `Baixando ${total - left.length + at + 1} de ${total}…`;
    let busy: ReturnType<Toasts['follow']> | undefined;
    const timer = setTimeout(() => {
      const run = () => {
        stopped = true;
        // One that is being written ends first.
        saves.cancel(account, left[at]!);
      };
      busy = toasts.follow(account, words(), { label: 'Cancelar', run });
    }, slow);
    const failed: { message: Message; why: Failed }[] = [];
    for (; at < left.length && !stopped; at++) {
      this.wait(all, at < left.length - 1);
      busy?.tell(words());
      const message = left[at]!;
      this.forget(account, message);
      const name = saveNameOf(message);
      const ended = await saves.start(account, message, name, how);
      if (ended?.state === 'saved') tickets.push(ended.ticket);
      if (ended?.state !== 'failed') continue;
      failed.push({ message, why: ended });
      // Without a place for one there is none for the others.
      if (ended.code.startsWith('SAVE_')) {
        const others = left.slice(at + 1);
        failed.push(...others.map((message) => ({ message, why: ended })));
        break;
      }
    }
    this.wait(all, false);
    clearTimeout(timer);
    busy?.end();
    if (failed.length && !stopped) return this.failAll(all, failed);
    if (!tickets.length) return;
    const action = this.showing(account, tickets);
    toasts.done({ account, text: files(all), action });
  }

  private wait(all: Together, waits: boolean): void {
    if (waits) this.waiting.add(all);
    else this.waiting.delete(all);
    this.system.hold(this.waiting.size > 0);
  }

  /** Says once why some did not come, and tries again only those that still did not. */
  private failAll(
    all: Together,
    failed: readonly { message: Message; why: Failed }[],
  ): void {
    const { account, total, tickets } = all;
    const { why } = failed.at(-1)!;
    const isPlace = why.code.startsWith('SAVE_');
    const reupload = failed.every(({ why }) => isExpired(why));
    const one = failed.length === 1;
    const verb = reupload
      ? one
        ? 'expirou'
        : 'expiraram'
      : one
        ? 'falhou'
        : 'falharam';
    /** Without those that were tried by themselves meanwhile. */
    const missing = new Set(failed.map(({ message }) => message));
    const stillSo = () => {
      const still = failed.filter(({ message }) => missing.has(message));
      if (still.length) this.failAll(all, still);
    };
    const again = () => {
      const left = failed
        .filter(({ message, why }) => canRetry(why) && missing.has(message))
        .map(({ message }) => message);
      const lost = failed.filter(({ why }) => !canRetry(why)).length;
      // Where nothing could be written, the place is asked for again.
      const { folder, ...rest } = { ...all, left, lost: all.lost + lost };
      void this.goOn(isPlace ? rest : { ...rest, folder }, reupload, stillSo);
    };
    const elsewhere = async () => {
      const chosen = await this.system.choose().catch(() => null);
      if (chosen === null) stillSo();
      else again();
    };
    const label = reupload ? 'Pedir ao celular' : 'Tentar de novo';
    const action =
      why.code === 'SAVE_FOLDER'
        ? { label: 'Mudar pasta', run: () => void elsewhere() }
        : { label, run: again };
    const takeBack = this.toasts.say({
      account,
      kind: tickets.length ? 'warning' : 'error',
      text: isPlace ? reasonOf(why) : `${failed.length} de ${total} ${verb}`,
      action: failed.some(({ why }) => canRetry(why)) ? action : undefined,
    });
    // One of them that is tried by itself leaves the words for the others.
    for (const { message } of failed)
      this.said.set(keyOf(account, message), () => {
        missing.delete(message);
        if (!missing.size) takeBack();
      });
  }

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
