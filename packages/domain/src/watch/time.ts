import { epochMillis } from "../reducer/entities/time.ts";

// The times a watch is sent, always in UTC: an offset would tell where the rig is. The domain
// reads no Date, so the text is made by hand, as `reducer/entities/time.ts` reads it.

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * `YYYY-MM-DDTHH:MM:SS` of a timestamp's instant in UTC, what is left of a second dropped.
 * Undefined where the year does not take four digits, as an offset can make it.
 */
function utc(timestamp: string): string | undefined {
  const seconds = Math.floor(epochMillis(timestamp) / 1000);
  const days = Math.floor(seconds / 86_400);
  const rest = seconds - days * 86_400;
  // H. Hinnant's civil_from_days, the reverse of the reader's days_from_civil.
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  if (year < 0 || year > 9999) return undefined;
  const date = `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
  return `${date}T${two(Math.floor(rest / 3600))}:${two(Math.floor(rest / 60) % 60)}:${two(rest % 60)}`;
}

const zoned = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : `${text}Z`;

export const toSecond = (timestamp: string): string | undefined => zoned(utc(timestamp));
export const toMinute = (timestamp: string): string | undefined =>
  zoned(utc(timestamp)?.slice(0, 16));
