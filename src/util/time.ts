/**
 * Time utilities (doc 02 §7).
 *
 * All event timestamps are `YYYY-MM-DDTHH:MM:SS+06:00` (Bangladesh time).
 * Decisions must never use the wall clock - only the event's own `ts`.
 */

const DHAKA_OFFSET_SECONDS = 6 * 60 * 60;
const SECONDS_PER_DAY = 86400;

/**
 * Parse an ISO-8601 timestamp with an explicit offset into epoch seconds.
 * Returns null when the string is not a well-formed timestamp.
 */
export function parseTs(ts: unknown): number | null {
  if (typeof ts !== 'string' || ts.length === 0) return null;
  // Strict shape: YYYY-MM-DDTHH:MM:SS(+HH:MM|Z)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/.test(ts)) return null;
  const epoch = Date.parse(ts);
  if (!Number.isFinite(epoch)) return null;
  // Reject impossible calendar dates such as 2026-02-31.
  const [datePart, timePart] = ts.split('T');
  const [y, m, d] = datePart.split('-').map(Number);
  const [hh, mm, ss] = timePart.slice(0, 8).split(':').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return null;
  const probe = new Date(Date.UTC(y, m - 1, d, hh, mm, ss));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  ) {
    return null;
  }
  return Math.floor(epoch / 1000);
}

/** Parse a `YYYY-MM-DD` calendar date into the Dhaka-epoch second of its midnight. */
export function parseDhakaDate(date: unknown): number | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return probe.getTime() / 1000 - DHAKA_OFFSET_SECONDS;
}

/** The hour a clock in Dhaka showed (0-23). */
export function dhakaHour(epochSeconds: number): number {
  const local = ((epochSeconds + DHAKA_OFFSET_SECONDS) % SECONDS_PER_DAY + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  return Math.floor(local / 3600);
}

/**
 * Hour bucket key for the per-hour hold capacity: one key per Dhaka clock
 * hour, regardless of the date.
 */
export function dhakaHourKey(epochSeconds: number): number {
  return Math.floor((epochSeconds + DHAKA_OFFSET_SECONDS) / 3600);
}

/** Whole minutes between two epoch seconds, rounded down. */
export function wholeMinutesBetween(from: number, to: number): number {
  return Math.floor((to - from) / 60);
}

/**
 * Calendar-day difference in Dhaka between `epochSeconds` and a `YYYY-MM-DD`
 * date. Positive when the date is in the past.
 */
export function dhakaDaysSince(epochSeconds: number, date: string | null | undefined): number | null {
  if (date == null) return null;
  const target = parseDhakaDate(date);
  if (target === null) return null;
  const now = dhakaStartOfDay(epochSeconds);
  const then = dhakaStartOfDay(target);
  return Math.round((now - then) / SECONDS_PER_DAY);
}

/** Midnight (Dhaka) of the day that contains `epochSeconds`. */
export function dhakaStartOfDay(epochSeconds: number): number {
  const local = epochSeconds + DHAKA_OFFSET_SECONDS;
  const dayStartLocal = Math.floor(local / SECONDS_PER_DAY) * SECONDS_PER_DAY;
  return dayStartLocal - DHAKA_OFFSET_SECONDS;
}

/** True when `ts` lies in [t - W*60, t] (both ends included). */
export function inWindow(eventTs: number, currentTs: number, windowMinutes: number): boolean {
  return eventTs >= currentTs - windowMinutes * 60 && eventTs <= currentTs;
}
