import { beforeEach, expect, it, vi } from "vitest";
import { getRuntime } from "../runtime";
import { deliverDailyAgenda } from "../services/daily-agenda";
import { dailyAgendaWorkflow } from "./daily-agenda";

const slept = vi.hoisted(() => [] as Date[]);
vi.mock("workflow", () => ({
  createHook: () => ({ getConflict: async () => null, [Symbol.dispose]() {} }),
  sleep: async (until: Date) => { slept.push(until); vi.setSystemTime(until); },
}));
vi.mock("../runtime", () => ({ getRuntime: vi.fn() }));
vi.mock("../services/daily-agenda", async (original) => ({ ...await original<object>(), deliverDailyAgenda: vi.fn() }));

beforeEach(() => {
  slept.length = 0;
  vi.useFakeTimers({ now: new Date("2026-12-01T13:20:00Z") });
  const row = {
    daily_agenda_enabled: true, daily_agenda_time: "07:00:00", daily_agenda_timezone: "America/Chicago",
    daily_agenda_schedule_version: 3,
  };
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
  vi.mocked(getRuntime).mockReturnValue({ db: { from: () => query } } as never);
  return () => { vi.useRealTimers(); vi.clearAllMocks(); };
});

const dates = () => vi.mocked(deliverDailyAgenda).mock.calls.map(([, input]) => input.date);

it("keeps sending on later days after one morning fails", async () => {
  vi.mocked(deliverDailyAgenda)
    .mockRejectedValueOnce(new Error("Poke is down"))
    .mockResolvedValueOnce({ skipped: null } as never)
    .mockResolvedValueOnce({ skipped: "disabled", continue: false } as never);
  await expect(dailyAgendaWorkflow("user", 3)).resolves.toEqual({ scheduled: false, reason: "disabled" });
  expect(dates()).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
});

it("still sends today's agenda when a replacement run starts shortly after the set time", async () => {
  vi.mocked(deliverDailyAgenda)
    .mockResolvedValueOnce({ skipped: null } as never)
    .mockResolvedValueOnce({ skipped: "disabled", continue: false } as never);
  await dailyAgendaWorkflow("user", 3, true);
  expect(dates()).toEqual(["2026-12-01", "2026-12-02"]);
});
