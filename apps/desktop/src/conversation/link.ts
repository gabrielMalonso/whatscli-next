import { invoke } from '@tauri-apps/api/core';
import type { Doing } from '../actions/doing.ts';

/** Somebody's mail and nothing else: a subject or a text in the address could be anyone's words. */
const mail = /^mailto:[a-zA-Z0-9._+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;
/** The Rust side opens no longer one. */
const longest = 8192;

/**
 * The whole address, as the browser reads it, or null for what is neither a page of the web nor
 * somebody's mail. Letters that only look like others show what they are.
 */
export function addressOf(text: string): string | null {
  if (mail.test(text)) return text.length > longest ? null : text;
  try {
    const { protocol, href } = new URL(text);
    return /^https?:$/.test(protocol) && href.length <= longest ? href : null;
  } catch {
    return null;
  }
}

/** Only on a click of the person. The Rust side checks the address again. */
export const openLink = (address: string, doing: Doing): void =>
  void invoke('open_link', { address }).catch(() =>
    doing.warn('Não foi possível abrir o link.'),
  );
