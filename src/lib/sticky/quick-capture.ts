import { WEEKDAYS } from "@/lib/sticky/recurrence-labels";
import { compactListSlug, listSlug, localDateKey } from "@/lib/sticky/workspace-helpers";
import type { StickyList } from "@/types/sticky";
import { format } from "date-fns";

export type QuickCaptureIntent = {
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  dateLabel: string | null;
  timeLabel: string | null;
  listId: string | null;
  listName: string | null;
};

export function nextWeekdayKey(day: number) {
  const today = new Date();
  let delta = (day - today.getDay() + 7) % 7;
  if (delta === 0) {
    delta = 7;
  }
  return localDateKey(delta);
}

export function cleanQuickCaptureTitle(value: string) {
  return value
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\b(?:at|by|on|for)\s*$/i, "")
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "")
    .trim();
}

export function extractCaptureListToken(
  value: string,
  lists: Array<Pick<StickyList, "id" | "name">>,
) {
  const matches = Array.from(value.matchAll(/(^|\s)#([a-z0-9][a-z0-9_-]*)/gi));

  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index];
    const token = match[2].toLowerCase();
    const compactToken = token.replace(/[-_]/g, "");
    const list = lists.find(
      (item) => listSlug(item.name) === token || compactListSlug(item.name) === compactToken,
    );

    if (!list) {
      continue;
    }

    const matchStart = (match.index ?? 0) + match[1].length;
    const matchEnd = matchStart + match[0].length - match[1].length;

    return {
      title: cleanQuickCaptureTitle(`${value.slice(0, matchStart)} ${value.slice(matchEnd)}`),
      list,
    };
  }

  return { title: value, list: null };
}

export function formatQuickTimeLabel(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return format(date, "h:mm a");
}

export function parseClockTime(hoursValue: string, minutesValue: string | undefined, meridiem?: string) {
  let hours = Number(hoursValue);
  const minutes = Number(minutesValue ?? "0");

  if (meridiem) {
    // "17pm" and "0am" are not clock times, so they stay part of the title.
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (meridiem.toLowerCase().startsWith("p") ? 12 : 0);
  }

  if (hours > 23 || minutes > 59) {
    return null;
  }

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

const QUICK_TIMES: Record<string, string> = {
  morning: "09:00",
  afternoon: "14:00",
  evening: "17:00",
  tonight: "18:00",
  noon: "12:00",
};

// A bare number is a quantity ("2 tickets", "10 pages"). It is only a time
// when it is written like one: with a colon, or with am/pm.
const EXPLICIT_TIME = /(?<![\w:.$])(?:(?:at|by|@)\s*)?(\d{1,2})(?::([0-5]\d)(?:\s*(am|pm|a\.m\.|p\.m\.)(?!\w))?|\s*(am|pm|a\.m\.|p\.m\.)(?!\w))(?![\w:])/gi;
// "today's notes" and "Monday's report" describe the task, not its date.
const NOT_POSSESSIVE = "(?!['\u2019]s?\\b)(?!-)";
const datePattern = (words: string) => new RegExp(`\\b(?:(?:on|by|for)\\s+)?${words}\\b${NOT_POSSESSIVE}`, "i");
const WORD_TIME = new RegExp(`\\b(?:(?:in\\s+the|this|at)\\s+)?(morning|afternoon|evening|tonight|noon)\\b${NOT_POSSESSIVE}`, "i");

export function parseQuickCaptureIntent(
  value: string,
  lists: Array<Pick<StickyList, "id" | "name">> = [],
): QuickCaptureIntent {
  const listIntent = extractCaptureListToken(value, lists);
  const originalTitle = listIntent.title.trim();
  let workingTitle = ` ${originalTitle} `;
  let dueDate: string | null = null;
  let dueTime: string | null = null;
  let dateLabel: string | null = null;
  let timeLabel: string | null = null;

  function remove(pattern: RegExp) {
    workingTitle = workingTitle.replace(pattern, " ");
  }

  const datePatterns: Array<{ pattern: RegExp; dueDate: () => string; label: string }> = [
    { pattern: datePattern("next\\s+week"), dueDate: () => localDateKey(7), label: "Next week" },
    { pattern: datePattern("tomorrow"), dueDate: () => localDateKey(1), label: "Tomorrow" },
    { pattern: datePattern("today"), dueDate: () => localDateKey(), label: "Today" },
  ];

  for (const option of datePatterns) {
    if (!dueDate && option.pattern.test(workingTitle)) {
      dueDate = option.dueDate();
      dateLabel = option.label;
      remove(option.pattern);
    }
  }

  if (!dueDate) {
    const weekdayPattern = datePattern(
      "(?:next\\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)",
    );
    const weekdayMatch = workingTitle.match(weekdayPattern);

    if (weekdayMatch) {
      const dayIndex = WEEKDAYS.findIndex(
        (day) => day.name.toLowerCase() === weekdayMatch[1].toLowerCase(),
      );
      if (dayIndex >= 0) {
        dueDate = nextWeekdayKey(dayIndex);
        dateLabel = WEEKDAYS[dayIndex].name;
        remove(weekdayPattern);
      }
    }
  }

  // The time someone typed always beats a loose word such as "morning".
  for (const match of workingTitle.matchAll(EXPLICIT_TIME)) {
    const parsedTime = parseClockTime(match[1], match[2], match[3] ?? match[4]);
    if (!parsedTime) continue;
    dueTime = parsedTime;
    timeLabel = formatQuickTimeLabel(parsedTime);
    workingTitle = `${workingTitle.slice(0, match.index)} ${workingTitle.slice(match.index + match[0].length)}`;
    break;
  }

  // Only words that place the task in time count: "Good morning email" keeps
  // its title, while "Gym tomorrow morning" and "in the morning" are schedules.
  const wordTimeMatch = workingTitle.match(WORD_TIME);
  if (wordTimeMatch) {
    const word = wordTimeMatch[1].toLowerCase();
    const isSchedule = word === "tonight" || word === "noon" || Boolean(dueDate) ||
      /^(?:in\s+the|this)\s/i.test(wordTimeMatch[0]) || /\b(?:morning|afternoon|evening)\s*$/i.test(workingTitle);
    if (isSchedule) {
      if (!dueTime) {
        dueTime = QUICK_TIMES[word];
        timeLabel = word === "tonight" ? "Tonight" : formatQuickTimeLabel(dueTime);
      }
      if (word === "tonight" && !dueDate) {
        dueDate = localDateKey();
        dateLabel = "Today";
      }
      remove(WORD_TIME);
    }
  }

  if (dueTime && !dueDate) {
    dueDate = localDateKey();
    dateLabel = "Today";
  }

  const title = cleanQuickCaptureTitle(workingTitle) || originalTitle;

  return {
    title,
    dueDate,
    dueTime,
    dateLabel,
    timeLabel,
    listId: listIntent.list?.id ?? null,
    listName: listIntent.list?.name ?? null,
  };
}
