"use client";

import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleHelp, Clock3, History, Minus, X, type LucideIcon } from "lucide-react";
import { occurrenceStatus, routineStatistics, type OccurrenceState } from "@sticky/domain";
import { createStickyPlatformClient } from "@/lib/sticky/api-client";
import { localDateKey } from "@/lib/sticky/recurrence";
import { routineWeeks } from "@/lib/sticky/routine-days";
import type { StickyTask, StickyWorkspaceData } from "@/types/sticky";
import styles from "./RoutineHistory.module.css";

type Routine = { id: string; template: { title: string }; tracking_since: string; retired: boolean };
type HistoryData = { tasks: StickyTask[]; statistics: ReturnType<typeof routineStatistics> };

type Correction = "completed" | "not_completed" | "skipped";

const DAY_STATES: Partial<Record<OccurrenceState, { label: string; icon: LucideIcon; tone: string }>> = {
  completed: { label: "Done", icon: Check, tone: styles.done },
  not_completed: { label: "Missed", icon: X, tone: styles.missed },
  skipped: { label: "Skipped", icon: Minus, tone: styles.skipped },
  pending: { label: "Not done yet", icon: Clock3, tone: styles.pending },
  unknown: { label: "Unknown", icon: CircleHelp, tone: styles.unknown },
};

const longDay = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

export function RoutineHistory({ workspace, demo, onChange }: {
  workspace: StickyWorkspaceData; demo: boolean; onChange: (task?: StickyTask) => void;
}) {
  const client = useMemo(() => demo ? null : createStickyPlatformClient(), [demo]);
  const titleId = useId();
  const queryClient = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [through, setThrough] = useState(localDateKey);
  const [from, setFrom] = useState(() => { const day = new Date(); day.setDate(day.getDate() - 29); return localDateKey(day); });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const routines = useQuery({
    queryKey: ["routine-history-list", demo], enabled: open,
    queryFn: async () => demo ? { routines: workspace.recurrenceRules.map(rule => ({ id: rule.id, template: { title: workspace.tasks.find(task => task.id === rule.taskId)?.title ?? "Routine" }, tracking_since: localDateKey(), retired: false })) }
      : client!.request<{ routines: Routine[] }>("/api/v1/routines"),
  });
  const routineId = selected || routines.data?.routines[0]?.id || "";
  const routine = routines.data?.routines.find(item => item.id === routineId);
  const history = useQuery({
    queryKey: ["routine-history", routineId, from, through, demo], enabled: open && !demo && Boolean(routineId) && Boolean(from && through) && from <= through,
    queryFn: () => client!.request<HistoryData>(`/api/v1/routines/${routineId}/history?from=${from}&through=${through}`),
  });
  const demoHistory = useMemo((): HistoryData | null => {
    if (!demo || !open) return null;
    const rule = workspace.recurrenceRules.find(item => item.id === routineId);
    const tasks = workspace.tasks.filter(task => task.routineId === routineId || task.id === rule?.taskId).map(task => ({ ...task, routineId, scheduledDate: task.scheduledDate ?? task.dueDate }));
    return { tasks: tasks.filter(task => task.scheduledDate && task.scheduledDate >= from && task.scheduledDate <= through), statistics: routineStatistics(tasks, from, through) };
  }, [demo, from, open, routineId, through, workspace]);
  const data = demo ? demoHistory : history.data;
  async function correct(task: StickyTask, status: Correction) {
    setBusy(true); setError("");
    try {
      if (demo) {
        onChange({ ...task, occurrenceStatus: status === "not_completed" ? occurrenceStatus({ ...task, isCompleted: false, occurrenceStatus: "pending" }) : status, isCompleted: status === "completed", completedAt: status === "completed" ? new Date().toISOString() : null });
      } else {
        await client!.request(`/api/v1/occurrences/${task.id}/status`, { method: "POST", body: JSON.stringify({ scheduledDate: task.scheduledDate, status, version: task.version }) });
        onChange();
        await history.refetch();
      }
      await queryClient.invalidateQueries({ queryKey: ["sticky-calendar-routines"] });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update that day."); }
    finally { setBusy(false); }
  }
  const stats = data?.statistics;
  const taskByDay = new Map(data?.tasks.map((task) => [task.scheduledDate!, task]));
  const picked = pickedDay ? taskByDay.get(pickedDay) : undefined;
  const pickedStatus = picked ? occurrenceStatus(picked) : null;
  const backwards = Boolean(from && through && from > through);
  const missedLabel = pickedDay && pickedDay >= localDateKey() ? "Not done" : "Missed";

  return <>
    <button type="button" className={styles.trigger} aria-label="Routine history" title="Routine history" onClick={() => setOpen(true)}><History size={18} /></button>
    {open && createPortal(
      <dialog
        ref={node => { dialog.current = node; if (node && !node.open) node.showModal(); }}
        className={styles.dialog}
        aria-labelledby={titleId}
        onClose={() => { setOpen(false); setPickedDay(null); setError(""); }}
        onMouseDown={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      >
        <div className={styles.sheet}>
          <header className={styles.header}>
            <h2 id={titleId}>Routine history</h2>
            <button type="button" className={styles.close} aria-label="Close routine history" onClick={() => dialog.current?.close()}><X size={18} /></button>
          </header>
          {routines.isPending ? <p role="status">Loading routines…</p> : null}
          {routines.error ? <p role="alert">Could not load routines. <button type="button" className={styles.link} onClick={() => void routines.refetch()}>Retry</button></p> : null}
          {routines.data?.routines.length === 0 ? <p>No repeating tasks yet. Set a task to repeat and its days show up here.</p> : null}
          {routine ? <>
            <label className={styles.field}><span>Routine</span>
              <select value={routineId} onChange={event => { setSelected(event.target.value); setPickedDay(null); }}>
                {routines.data?.routines.map(item => <option key={item.id} value={item.id}>{item.template.title}{item.retired ? " (repeat stopped)" : ""}</option>)}
              </select>
            </label>

            {stats ? <section className={styles.score} aria-label="Completion">
              <p className={styles.rate}>{stats.rate === null ? "–" : <>{stats.rate}<i>%</i></>}</p>
              <div>
                <strong>{stats.denominator ? `${stats.completed} of ${stats.denominator} ${stats.denominator === 1 ? "day" : "days"} done` : "No finished days yet"}</strong>
                <span className={styles.bar} aria-hidden="true"><i style={{ width: `${stats.rate ?? 0}%` }} /></span>
                <small>{[
                  `${stats.notCompleted} missed`,
                  stats.skipped ? `${stats.skipped} skipped` : null,
                  stats.pending ? `${stats.pending} still open` : null,
                  stats.unknown ? `${stats.unknown} unknown` : null,
                ].filter(Boolean).join(" · ")}. Only done and missed days count.</small>
              </div>
            </section> : null}

            <div className={styles.range}>
              <label className={styles.field}><span>From</span><input type="date" value={from} max={through || undefined} onChange={event => setFrom(event.target.value)} /></label>
              <label className={styles.field}><span>Through</span><input type="date" value={through} min={from || undefined} onChange={event => setThrough(event.target.value)} /></label>
            </div>
            {backwards ? <p role="alert">Choose an end date on or after the start date.</p> : null}
            {!demo && !backwards && history.isPending ? <p role="status">Loading days…</p> : null}
            {history.error ? <p role="alert">Could not load history. <button type="button" className={styles.link} onClick={() => void history.refetch()}>Retry</button></p> : null}

            {data && !backwards ? <>
              <div className={styles.days} role="group" aria-label="Days. Choose one to correct it.">
                <div className={styles.week} aria-hidden="true"><span />{["S", "M", "T", "W", "T", "F", "S"].map((day, index) => <span key={index} className={styles.weekday}>{day}</span>)}</div>
                {routineWeeks(from, through).map(week => <div key={week.key} className={styles.week}>
                  <span className={styles.month} aria-hidden="true">{week.month}</span>
                  {week.days.map((day, index) => {
                    const task = day ? taskByDay.get(day) : undefined;
                    const state = task ? DAY_STATES[occurrenceStatus(task)] : undefined;
                    if (!day || !state) return <span key={index} className={day ? styles.blank : undefined} aria-hidden="true">{day ? Number(day.slice(8)) : null}</span>;
                    const Icon = state.icon;
                    return <button
                      key={index}
                      type="button"
                      className={`${styles.day} ${state.tone}`}
                      aria-label={`${longDay(day)}: ${state.label}`}
                      aria-pressed={pickedDay === day}
                      title={`${longDay(day)}: ${state.label}`}
                      onClick={() => { setError(""); setPickedDay(current => current === day ? null : day); }}
                    ><Icon size={15} strokeWidth={2.6} aria-hidden="true" /><b>{Number(day.slice(8))}</b></button>;
                  })}
                </div>)}
              </div>
              <ul className={styles.legend}>
                {(["completed", "not_completed", "skipped"] as const).map(key => {
                  const state = DAY_STATES[key]!;
                  const Icon = state.icon;
                  return <li key={key}><i className={state.tone}><Icon size={11} strokeWidth={3} aria-hidden="true" /></i>{state.label}</li>;
                })}
              </ul>
              <p className={styles.note}>
                {data.tasks.length ? "Missed means it was not checked off in Sticky. " : "Nothing recorded in these dates. "}
                Sticky has tracked this routine since {longDay(routine.tracking_since.slice(0, 10))}; plain days have no record and never count against you.
              </p>
            </> : null}

            {picked && pickedDay && pickedStatus ? <section className={styles.correction} aria-label={`Correct ${longDay(pickedDay)}`}>
              <div>
                <strong>{longDay(pickedDay)}</strong>
                <span role="status">{busy ? "Saving…" : DAY_STATES[pickedStatus]?.label}{!busy && picked.completedAt ? ` · checked off ${new Date(picked.completedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}</span>
                {error ? <span role="alert">{error}</span> : null}
              </div>
              <div className={styles.choices} role="group" aria-label={`Status for ${pickedDay}`}>
                {([["completed", "Done"], ["not_completed", missedLabel], ["skipped", "Skipped"]] as Array<[Correction, string]>).map(([value, label]) => {
                  const active = pickedStatus === value || (value === "not_completed" && pickedStatus === "pending");
                  const { icon: Icon, tone } = DAY_STATES[value]!;
                  return <button key={value} type="button" className={active ? tone : undefined} aria-pressed={active} disabled={busy} onClick={() => { if (!active) void correct(picked, value); }}><Icon size={14} strokeWidth={2.6} aria-hidden="true" />{label}</button>;
                })}
              </div>
            </section> : null}
          </> : null}
        </div>
      </dialog>, document.body)}
  </>;
}
