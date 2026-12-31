import { useEffect, useState } from 'react';
import type { Part } from '../account.tsx';
import type { Arriving } from './arriving.ts';

/** The history that is on its way, until it is whole or nothing more of it comes. */
export function useArriving(parts: readonly Part[]): Arriving | null {
  // The last to end, because one that stopped coming can still be there.
  const [arriving = null] = parts
    .flatMap(({ account }) => account.arriving ?? [])
    .sort((one, other) => other.until - one.until);
  const until = arriving?.until ?? 0;
  const [over, setOver] = useState(0);
  useEffect(() => {
    if (!until) return;
    const end = setTimeout(() => setOver(until), until - Date.now());
    return () => clearTimeout(end);
  }, [until]);
  return over < until ? arriving : null;
}

/** A thin line under the name of the list. Without a percentage, it only moves. */
export const ArrivingLine = ({ percent }: Arriving) => (
  <div
    className="arriving-line"
    role="progressbar"
    aria-label="Conversas chegando"
    {...(percent !== null && { 'aria-valuenow': percent })}
  >
    <i style={percent === null ? undefined : { width: `${percent}%` }} />
  </div>
);
