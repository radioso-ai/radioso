/**
 * The UTC month every usage counter is scoped to. Shared so a surface that reports a
 * counter reads the same period the charge was written under: a second copy of these
 * two lines is how a list silently stops agreeing with enforcement.
 */

export const currentPeriodStart = (date = new Date()): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;

export const nextPeriodStart = (periodStart: string): string => {
  const [year, month] = periodStart.split("-").map((part) => Number(part));
  return new Date(Date.UTC(year, month, 1)).toISOString();
};

export const previousPeriodStart = (periodStart: string): string => {
  const [year, month] = periodStart.split("-").map((part) => Number(part));
  return currentPeriodStart(new Date(Date.UTC(year, month - 2, 1)));
};

/** A `YYYY-MM` period a caller asks for, as its period start; the current period when it names none. */
export const normalizePeriodStart = (value: string | undefined): string =>
  value ? new Date(`${value}-01T00:00:00.000Z`).toISOString().slice(0, 10) : currentPeriodStart();
