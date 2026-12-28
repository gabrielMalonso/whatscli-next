import { safeText } from '../list/text.ts';
import type { Doing } from './doing.ts';

/** Copies only when the person asks, and without the characters that hide or reorder text. */
export async function copyText(text: string, doing: Doing): Promise<void> {
  try {
    await navigator.clipboard.writeText(safeText(text));
    doing.confirm('Copiado');
  } catch {
    doing.warn('Não deu para copiar. Selecione o texto e use o teclado.');
  }
}
