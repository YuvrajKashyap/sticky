import { humanDate, plural } from "@/lib/sticky/workspace-helpers";
import type { RecurrenceFrequency, StickyRecurrenceRule } from "@/types/sticky";
import { monthDaysLabel } from "@sticky/domain";
import { format } from "date-fns";

export const WEEKDAYS = [
  { label: "S", short: "Sun", name: "Sunday", value: 0 },
  { label: "M", short: "Mon", name: "Monday", value: 1 },
  { label: "T", short: "Tue", name: "Tuesday", value: 2 },
  { label: "W", short: "Wed", name: "Wednesday", value: 3 },
  { label: "T", short: "Thu", name: "Thursday", value: 4 },
  { label: "F", short: "Fri", name: "Friday", value: 5 },
  { label: "S", short: "Sat", name: "Saturday", value: 6 },
];

export function startDayOfWeek(date: string) {
  return new Date(`${date}T00:00:00`).getDay();
}

export function startMonthDay(date: string) {
  return Number(date.slice(8, 10)) || 1;
}

export function clampMonthDay(value: number) {
  return Math.min(31, Math.max(1, value || 1));
}

export function recurrenceUsesDays(frequency: RecurrenceFrequency) {
  return frequency === "weekly" || frequency === "custom";
}

export function recurrenceUsesMonthDay(frequency: RecurrenceFrequency) {
  return frequency === "monthly" || frequency === "yearly" || frequency === "custom";
}

export function recurrenceCadence(rule: StickyRecurrenceRule) {
  const interval = Math.max(1, rule.intervalCount);
  const every = interval === 1 ? "Every" : `Every ${interval}`;

  if (rule.frequency === "daily") {
    return `${every} ${plural(interval, "day")}`;
  }

  if (rule.frequency === "weekly") {
    const days = rule.daysOfWeek
      .map((day) => WEEKDAYS.find((item) => item.value === day)?.short)
      .filter(Boolean)
      .join(", ");
    return days
      ? `${every} ${plural(interval, "week")} on ${days}`
      : `${every} ${plural(interval, "week")}`;
  }

  if (rule.frequency === "monthly") {
    if (rule.monthDays?.length) return `${every} ${plural(interval, "month")} on ${monthDaysLabel(rule.monthDays)}`;
    return `${every} ${plural(interval, "month")} on day ${
      rule.monthDay ?? startMonthDay(rule.startsOn)
    }`;
  }

  if (rule.frequency === "yearly") {
    const start = new Date(`${rule.startsOn}T00:00:00`);
    const monthLabel = format(start, "MMM");
    return `${every} ${plural(interval, "year")} on ${monthLabel} ${
      rule.monthDay ?? startMonthDay(rule.startsOn)
    }`;
  }

  const weeklyDays = rule.daysOfWeek
    .map((day) => WEEKDAYS.find((item) => item.value === day)?.short)
    .filter(Boolean)
    .join(", ");
  const monthDay = rule.monthDay ? `day ${rule.monthDay}` : null;
  const pieces = [weeklyDays ? `on ${weeklyDays}` : null, monthDay].filter(Boolean);

  return pieces.length
    ? `${every} custom cycle ${pieces.join(" and ")}`
    : `${every} custom cycle`;
}

export function recurrenceBoundary(rule: StickyRecurrenceRule) {
  const start = `Starts ${humanDate(rule.startsOn)}`;

  if (rule.endType === "on_date") {
    return `${start} - Ends ${humanDate(rule.endDate ?? rule.startsOn)}`;
  }

  if (rule.endType === "after_count") {
    const count = rule.occurrenceCount ?? 1;
    return `${start} - Ends after ${count} ${plural(count, "time")}`;
  }

  return `${start} - No end date`;
}
