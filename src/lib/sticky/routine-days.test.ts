import { expect, it } from "vitest";
import { routineWeeks } from "./routine-days";

it("lays a range out in Sunday-first weeks and names each new month once", () => {
  const weeks = routineWeeks("2026-11-26", "2026-12-07");
  expect(weeks.map((week) => week.month)).toEqual(["Nov", "Dec", null]);
  expect(weeks[0].days).toEqual([null, null, null, null, "2026-11-26", "2026-11-27", "2026-11-28"]);
  expect(weeks[2].days.slice(0, 3)).toEqual(["2026-12-06", "2026-12-07", null]);
});

it("handles one day and refuses a backwards or empty range", () => {
  expect(routineWeeks("2026-12-25", "2026-12-25")[0].days.filter(Boolean)).toEqual(["2026-12-25"]);
  expect(routineWeeks("2026-12-25", "2026-12-24")).toEqual([]);
  expect(routineWeeks("", "2026-12-24")).toEqual([]);
});
