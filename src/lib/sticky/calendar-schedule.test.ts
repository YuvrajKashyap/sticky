import { describe, expect, it } from "vitest";
import type { StickyCalendarEvent } from "./calendar-events";
import {
  buildOccurrences, bySchedule, draftFromEvent, draftProblems, draftToInput, moveDraftStart, newEventDraft, nowRowIndex, occurrenceTime, UNTIMED_MINUTES,
} from "./calendar-schedule";

const base: StickyCalendarEvent = {
  id: "e", calendarId: "c", taskId: null, title: "Event", details: "", location: "", allDay: false,
  startAt: null, endAt: null, startDate: null, endDate: null, timezone: "America/Chicago",
  status: "confirmed", transparency: "opaque", color: null, version: 3,
};
const at = (day: number, hour: number, minute = 0) => new Date(2026, 8, day, hour, minute).toISOString();
const timed = (startAt: string, endAt: string) => ({ ...base, startAt, endAt });
const draft = (patch = {}) => ({ ...newEventDraft(new Date(2026, 8, 14), 540, "America/Chicago"), title: "Shift", ...patch });

describe("days an event covers", () => {
  it("splits an overnight event across both days", () => {
    const days = buildOccurrences([timed(at(14, 22), at(15, 2))]);
    expect([...days.keys()]).toEqual(["2026-09-14", "2026-09-15"]);
    expect(days.get("2026-09-14")![0]).toMatchObject({ startMin: 1320, endMin: 1440, isStart: true, isEnd: false });
    expect(days.get("2026-09-15")![0]).toMatchObject({ startMin: 0, endMin: 120, isStart: false, isEnd: true });
    expect(occurrenceTime(days.get("2026-09-14")![0])).toBe("10 PM – Tue 2 AM");
    expect(occurrenceTime(days.get("2026-09-15")![0])).toBe("Until 2 AM");
  });

  it("keeps an event ending at midnight on its own day", () => {
    const days = buildOccurrences([timed(at(14, 22), at(15, 0))]);
    expect([...days.keys()]).toEqual(["2026-09-14"]);
    expect(days.get("2026-09-14")![0]).toMatchObject({ endMin: 1440, isEnd: true });
  });

  it("fills the middle of a three-day event", () => {
    const days = buildOccurrences([timed(at(14, 9), at(16, 17))]);
    expect(occurrenceTime(days.get("2026-09-15")![0])).toBe("All day");
    expect(days.size).toBe(3);
  });

  it("stops an all-day event on its real last day", () => {
    const days = buildOccurrences([{ ...base, allDay: true, startDate: "2026-09-14", endDate: "2026-09-16" }]);
    expect([...days.keys()]).toEqual(["2026-09-14", "2026-09-15"]);
  });
});

describe("event editor", () => {
  it("shows the inclusive last day and saves the exclusive one", () => {
    const event = { ...base, allDay: true, startDate: "2026-12-30", endDate: "2027-01-02" };
    const opened = draftFromEvent(event, "2026-09-01");
    expect(opened).toMatchObject({ date: "2026-12-30", endDate: "2027-01-01" });
    expect(draftToInput(opened)).toMatchObject({ allDay: true, startDate: "2026-12-30", endDate: "2027-01-02" });
  });

  it("round-trips an overnight event in the event's own zone", () => {
    const event = timed("2026-09-15T03:00:00.000Z", "2026-09-15T07:00:00.000Z");
    const opened = draftFromEvent(event, "2026-09-01");
    expect(opened).toMatchObject({ date: "2026-09-14", startTime: "22:00", endDate: "2026-09-15", endTime: "02:00" });
    expect(draftToInput(opened)).toMatchObject({ startAt: event.startAt, endAt: event.endAt });
  });

  it("edits the series anchor of a repeating event", () => {
    const event = { ...timed("2026-09-14T13:30:00.000Z", "2026-09-14T14:45:00.000Z"), recurrence: ["FREQ=WEEKLY"], series: { startAt: "2026-08-24T13:30:00.000Z", endAt: "2026-08-24T14:45:00.000Z", startDate: null, endDate: null } };
    expect(draftFromEvent(event, "2026-09-01")).toMatchObject({ date: "2026-08-24", endDate: "2026-08-24", startTime: "08:30", repeating: true });
  });

  it("rolls a late new event into the next day", () => {
    expect(newEventDraft(new Date(2026, 8, 14), 23 * 60, "UTC")).toMatchObject({ date: "2026-09-14", startTime: "23:00", endDate: "2026-09-15", endTime: "00:00" });
  });

  it("keeps the length when the start moves", () => {
    expect(moveDraftStart(draft(), { startTime: "23:30" })).toMatchObject({ date: "2026-09-14", endDate: "2026-09-15", endTime: "00:30" });
    expect(moveDraftStart(draft({ allDay: true, endDate: "2026-09-16" }), { date: "2026-09-30" })).toMatchObject({ endDate: "2026-10-02" });
    expect(moveDraftStart(draft({ date: "" }), { date: "2026-09-20" })).toMatchObject({ endDate: "2026-09-20" });
  });

  it("explains every reason saving is blocked", () => {
    expect(draftProblems(draft())).toEqual([]);
    expect(draftProblems(draft({ title: " " }))).toMatchObject([{ field: "title" }]);
    expect(draftProblems(draft({ startTime: "22:00", endTime: "02:00" }))).toMatchObject([{ field: "end", nextDayFixes: true }]);
    expect(draftProblems(draft({ startTime: "22:00", endTime: "02:00", endDate: "2026-09-15" }))).toEqual([]);
    expect(draftProblems(draft({ allDay: true, endDate: "2026-09-13" }))).toMatchObject([{ field: "end", message: "The last day is before the first day." }]);
    expect(draftProblems(draft({ title: "", endDate: "" })).map((problem) => problem.field)).toEqual(["title", "end"]);
  });
});

it("orders a day purely by time and places the now line", () => {
  const rows = [
    { minutes: UNTIMED_MINUTES, title: "Any time" }, { minutes: 600, title: "Standup" }, { minutes: -1, title: "Offsite" }, { minutes: 420, title: "Repeating gym" },
  ].sort(bySchedule);
  expect(rows.map((row) => row.title)).toEqual(["Offsite", "Repeating gym", "Standup", "Any time"]);
  expect(nowRowIndex(rows, 500)).toBe(2);
  expect(nowRowIndex(rows, 700)).toBe(3);
  expect(nowRowIndex(rows, null)).toBe(-1);
  expect(nowRowIndex([rows[0], rows[3]], 500)).toBe(-1);
});
