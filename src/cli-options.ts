import { parseArgs } from 'node:util';
import { CommandError } from './errors.js';

export const argumentsBeforeTerminator = process.argv.slice(
  2,
  process.argv.indexOf('--', 2) < 0 ? undefined : process.argv.indexOf('--', 2),
);
// Recover only an unambiguous explicit selector before parseArgs can reject another option.
// Unknown/missing option values do not become paths or action labels.
export const selectors = argumentsBeforeTerminator.flatMap<
  { path: string } | { account: string }
>((arg, index, args) => {
  const name = arg.split('=', 1)[0];
  if (name !== '--data-dir' && name !== '--account') return [];
  const value = arg.includes('=')
    ? arg.slice(arg.indexOf('=') + 1)
    : args[index + 1] && !args[index + 1]!.startsWith('-')
      ? args[index + 1]!
      : '';
  return [name === '--account' ? { account: value } : { path: value }];
});

const optionSpec = {
  'data-dir': { type: 'string' },
  account: { type: 'string' },
  'expect-account': { type: 'string' },
  offline: { type: 'boolean' },
  foreground: { type: 'boolean' },
  'allow-jid': { type: 'string' },
  jid: { type: 'string' },
  key: { type: 'string' },
  text: { type: 'string' },
  file: { type: 'string' },
  sticker: { type: 'string' },
  favorites: { type: 'boolean' },
  recent: { type: 'boolean' },
  sound: { type: 'boolean' },
  'without-sound': { type: 'boolean' },
  mime: { type: 'string' },
  caption: { type: 'string' },
  out: { type: 'string' },
  'with-media': { type: 'boolean' },
  'confirm-files': { type: 'string' },
  id: { type: 'string' },
  participant: { type: 'string' },
  'from-me': { type: 'string' },
  emoji: { type: 'string' },
  remove: { type: 'boolean' },
  members: { type: 'boolean' },
  query: { type: 'string' },
  'quote-id': { type: 'string' },
  'quote-from-me': { type: 'string' },
  'quote-participant': { type: 'string' },
  limit: { type: 'string' },
  offset: { type: 'string' },
  after: { type: 'string' },
  before: { type: 'string' },
  has: { type: 'string' },
  since: { type: 'string' },
  days: { type: 'string' },
  'time-zone': { type: 'string' },
  tail: { type: 'string' },
  kind: { type: 'string' },
  phone: { type: 'string' },
  cancel: { type: 'boolean' },
  from: { type: 'string' },
  to: { type: 'string' },
  origin: { type: 'string' },
  code: { type: 'string' },
  command: { type: 'string' },
  correlation: { type: 'string' },
  cursor: { type: 'string' },
  unread: { type: 'string' },
  archived: { type: 'string' },
  'observed-only': { type: 'boolean' },
  'with-messages': { type: 'boolean' },
  name: { type: 'string' },
  'wait-ack-ms': { type: 'string' },
  'if-latest-incoming': { type: 'string' },
  include: { type: 'string' },
  'max-text': { type: 'string' },
} as const;

export function options() {
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      tokens: true,
      options: optionSpec,
    });
    if (
      parsed.tokens.filter(
        (token) => token.kind === 'option' && token.name === 'expect-account',
      ).length > 1
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Use --expect-account once; it cannot be repeated',
      );
    if (
      parsed.tokens.filter(
        (token) =>
          token.kind === 'option' &&
          (token.name === 'account' || token.name === 'data-dir'),
      ).length > 1
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Use --account or --data-dir once; selectors cannot be repeated or combined',
      );
    return parsed;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Invalid command-line options; use help for the JSON command reference',
    );
  }
}

export type Values = ReturnType<typeof options>['values'];

// -h or --help right after a string option sits where its value belongs: let
// parseArgs refuse it instead of answering with help. Use --text=-h to send
// that text.
export const helpRequested = (() => {
  for (let index = 0; index < argumentsBeforeTerminator.length; index++) {
    const arg = argumentsBeforeTerminator[index]!;
    if (arg === '--help' || arg === '-h') return true;
    const name = arg.startsWith('--') && !arg.includes('=') ? arg.slice(2) : '';
    if (
      Object.hasOwn(optionSpec, name) &&
      optionSpec[name as keyof typeof optionSpec].type === 'string'
    )
      index++;
  }
  return false;
})();

export const required = (value: string | undefined, name: string): string => {
  if (!value)
    throw new CommandError('INVALID_ARGUMENT', `--${name} is required`);
  return value;
};

/** Refuses the options that this command does not have. */
export function only(values: Values, action: string, allowed: string[]): void {
  for (const key of Object.keys(values))
    if (
      key !== 'data-dir' &&
      key !== 'account' &&
      key !== 'expect-account' &&
      !allowed.includes(key)
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        `--${key} is not valid for ${action}`,
      );
}
