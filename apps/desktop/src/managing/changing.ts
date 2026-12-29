import { useState } from 'react';
import { failureOf } from '../media/files.ts';

/** One change at a time, and why the last one did not happen. */
export function useChanging() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Resolves to whether it was done. */
  const run = async (change: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      await change();
      return true;
    } catch (error) {
      setProblem(failureOf(error).reason);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}
