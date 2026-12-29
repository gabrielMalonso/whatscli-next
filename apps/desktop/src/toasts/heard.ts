import type { Doing } from '../actions/doing.ts';
import type { Toast } from './toasts.ts';

// For the tests of what says something: the words of an account, as its toasts have them.

const isProblem = ({ kind }: Toast): boolean =>
  kind === 'error' || kind === 'warning';
const lastOf = ({ toasts }: Doing): Toast | undefined =>
  toasts.snapshot().findLast((toast) => !isProblem(toast));

/** What was refused or not confirmed, the last one last. */
export const problemsOf = ({ toasts }: Doing): string[] =>
  toasts
    .snapshot()
    .filter(isProblem)
    .map(({ text }) => text);
/** What was done last, or is being done, and what takes it back. */
export const wordOf = (doing: Doing): string | null =>
  lastOf(doing)?.text ?? null;
export const undoOf = (doing: Doing): (() => void) | null =>
  lastOf(doing)?.undo ?? null;
/** The person closes every problem. */
export const dismiss = ({ toasts }: Doing): void => toasts.drop(isProblem);
