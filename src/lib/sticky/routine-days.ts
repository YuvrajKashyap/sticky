import { shiftDayKey } from "@/lib/sticky/calendar-schedule";

export type RoutineWeek = { key: string; month: string | null; days: Array<string | null> };

const monthName = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });

/**
 * Lay a date range out as Sunday-first weeks. Days outside the range are null,
 * and a week carries a month name when a new month starts in it.
 */
export function routineWeeks(from: string, through: string): RoutineWeek[] {
  if (!from || !through || from > through) return [];
  const weeks: RoutineWeek[] = [];
  let labelled = "";
  for (let sunday = shiftDayKey(from, -new Date(`${from}T12:00:00Z`).getUTCDay()); sunday <= through; sunday = shiftDayKey(sunday, 7)) {
    const days = Array.from({ length: 7 }, (_, index) => shiftDayKey(sunday, index)).map((key) => (key < from || key > through ? null : key));
    const last = days.findLast((key) => key !== null)!;
    const month = last.slice(0, 7);
    weeks.push({ key: sunday, month: month === labelled ? null : monthName(last), days });
    labelled = month;
  }
  return weeks;
}
