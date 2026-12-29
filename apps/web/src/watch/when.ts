/** `at` as the page says a moment: the time, with the day where that is not today. */
export function when(at: string | number, now: number, timeZone?: string): string {
  const moment = new Date(at);
  const zone = timeZone === undefined ? {} : { timeZone };
  const day = (of: Date) =>
    of.toLocaleDateString("en-GB", { ...zone, day: "numeric", month: "short", year: "numeric" });
  const time = moment.toLocaleTimeString("en-GB", { ...zone, hour: "2-digit", minute: "2-digit" });
  const today = day(new Date(now));
  const of = day(moment);
  if (of === today) return time;
  // The year only where it is another one.
  const short = of.slice(-5) === today.slice(-5) ? of.slice(0, -5) : of;
  return `${short}, ${time}`;
}
