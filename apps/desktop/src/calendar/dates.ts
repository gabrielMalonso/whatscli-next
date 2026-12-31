/** Days as the clock of this computer has them. Each `Date` here is where one begins. */

const two = (value: number) => String(value).padStart(2, '0');
/** `YYYY-MM`, as the runtime names a month. */
export const monthOf = (day: Date): string =>
  `${day.getFullYear()}-${two(day.getMonth() + 1)}`;

export const dayOf = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** The first second of a day, which is not midnight where the clock skips it. */
export const secondsOf = (day: Date): number =>
  Math.max(0, day.getTime() / 1000);

/** All the days of its month. */
export function daysOf(day: Date): Date[] {
  const [year, month] = [day.getFullYear(), day.getMonth()];
  const count = new Date(year, month + 1, 0).getDate();
  return Array.from(
    { length: count },
    (_, index) => new Date(year, month, index + 1),
  );
}

/** The runtime has no day before this one. */
const first = new Date(1970, 0, 1);
/** No month after the one of today is there to see, but the days of that one are. */
const within = (day: Date, today: Date): Date => {
  const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  return day < first ? first : day > last ? last : day;
};

export const movedByDays = (day: Date, by: number, today: Date): Date =>
  within(
    new Date(day.getFullYear(), day.getMonth(), day.getDate() + by),
    today,
  );

/** The same day of another month, or the last one of a shorter month. */
export function movedByMonths(day: Date, by: number, today: Date): Date {
  const [year, month] = [day.getFullYear(), day.getMonth() + by];
  const count = new Date(year, month + 1, 0).getDate();
  return within(new Date(year, month, Math.min(day.getDate(), count)), today);
}
