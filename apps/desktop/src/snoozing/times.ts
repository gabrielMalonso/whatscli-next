/** What is offered. `detail` is the hour here, and the date too when the label does not tell it. */
export type Time = { label: string; at: Date; detail: string };

const tonight = 20;
const morning = 9;
const monday = 1;

/** Only what is still to come, and each moment once. */
export function timesFrom(now: Date): Time[] {
  const on = (days: number, hour: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const toMonday = (monday - now.getDay() + 7) % 7 || 7;
  const night = on(0, tonight);
  const times = [
    { label: 'Daqui a 1 hora', at: new Date(now.getTime() + 3_600_000) },
    ...(night > now ? [{ label: 'Hoje à noite', at: night }] : []),
    { label: 'Amanhã', at: on(1, morning) },
    // On a Sunday it is tomorrow.
    ...(toMonday > 1 ? [{ label: 'Segunda', at: on(toMonday, morning) }] : []),
  ];
  return times.map(({ label, at }) => ({
    label,
    at,
    // On a Monday, it is the one after.
    detail: day(at) - day(now) === 7 ? backAt(at, now) : hourOf(at),
  }));
}

const hourOf = (at: Date): string =>
  `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;

const day = (at: Date) =>
  Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000;

/** When a chat comes back, as short as its row needs. */
export function backAt(at: Date, now: Date): string {
  const days = day(at) - day(now);
  if (days <= 0) return hourOf(at);
  const name =
    days === 1
      ? 'amanhã'
      : days < 7
        ? at.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
        : at.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  return `${name}, ${hourOf(at)}`;
}
