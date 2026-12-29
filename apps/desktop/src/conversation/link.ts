import { invoke } from '@tauri-apps/api/core';
import type { Doing } from '../actions/doing.ts';

/**
 * The whole address, as the browser reads it, or null for what is no page of the web. Letters
 * that only look like others show what they are.
 */
export function addressOf(text: string): string | null {
  try {
    const { protocol, href } = new URL(text);
    return protocol === 'https:' || protocol === 'http:' ? href : null;
  } catch {
    return null;
  }
}

/** Only on a click of the person. The Rust side checks the address again. */
export const openLink = (address: string, doing: Doing): void =>
  void invoke('open_link', { address }).catch(() =>
    doing.warn('Não foi possível abrir o link.'),
  );
