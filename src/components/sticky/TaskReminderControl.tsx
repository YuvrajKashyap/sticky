"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, BellOff, BellRing, Bot, CalendarDays, ChevronDown, Clock3, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { createStickyPlatformClient } from "@/lib/sticky/api-client";
import type { StickyTask } from "@/types/sticky";
import {
  DatePanel,
  SchedulerChip,
  TimePanel,
  captureDateLabel,
  captureTimeLabel,
} from "./CaptureScheduler";
import { springs } from "./motion";

type Reminder = {
  id: string;
  remindAt: string;
  channels: ["poke"];
  kind: "absolute" | "relative";
  relativeMinutes: number | null;
  isDefault: boolean;
  status: string;
  version: number;
};

const whenFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const leadLabels: Record<number, string> = { 0: "At due time", 60: "1 hour before", 1440: "1 day before" };

function leadLabel(minutes: number) {
  return leadLabels[minutes] ?? `${minutes} min before`;
}

export function TaskReminderControl({ task }: { task: StickyTask }) {
  const client = useMemo(() => createStickyPlatformClient(), []);
  const queryClient = useQueryClient();
  const [customDate, setCustomDate] = useState("");
  const [customTime, setCustomTime] = useState("");
  const [customMinutes, setCustomMinutes] = useState("");
  const [openPanel, setOpenPanel] = useState<"date" | "time" | null>(null);
  const [message, setMessage] = useState<{ text: string; failed?: boolean } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  // Nothing can be scheduled before sign-in, so say that instead of failing oddly.
  const request = <T,>(path: string, init: RequestInit) => {
    if (!client) throw new Error("Sign in to use reminders.");
    return client.request<T>(path, init);
  };
  const reportFailure = (error: Error) => setMessage({ text: error.message, failed: true });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["reminders", task.id] });
  const reminders = useQuery({
    queryKey: ["reminders", task.id],
    enabled: Boolean(client),
    queryFn: () => client!.request<{ reminders: Reminder[] }>(`/api/v1/reminders?taskId=${task.id}`),
  });
  const createReminder = useMutation({
    mutationFn: async (body: object) => request(`/api/v1/tasks/${task.id}/reminders`, {
      method: "POST",
      body: JSON.stringify({ ...body, channels: ["poke"] }),
    }),
    onSuccess: () => {
      setMessage({ text: "Reminder scheduled." });
      setCustomDate("");
      setCustomTime("");
      setCustomMinutes("");
      setOpenPanel(null);
      void refresh();
    },
    onError: reportFailure,
  });
  const deleteReminders = useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(ids.map((id) => request(`/api/v1/reminders/${id}`, { method: "DELETE", body: "{}" })));
      const failed = results.filter((result) => result.status === "rejected");
      if (failed.length) {
        throw new Error(ids.length === 1 ? failed[0].reason.message : `${failed.length} of ${ids.length} reminders could not be turned off. Try again.`);
      }
    },
    onSuccess: (_result, ids) => setMessage({ text: ids.length === 1 ? "Reminder turned off." : `${ids.length} reminders turned off.` }),
    onError: reportFailure,
    // Some may have been removed even when another failed.
    onSettled: () => void refresh(),
  });
  const canUseRelative = Boolean(task.dueDate && task.dueTime);
  const customReady = Boolean(customDate && customTime);
  const parsedCustomMinutes = customMinutes === "" ? null : Number(customMinutes);
  const customMinutesReady = parsedCustomMinutes !== null
    && Number.isInteger(parsedCustomMinutes)
    && parsedCustomMinutes >= 0
    && parsedCustomMinutes <= 525600;
  const activeReminders = (reminders.data?.reminders.filter((reminder) => reminder.status === "scheduled") ?? [])
    .sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  const relativeReminder = (minutes: number) => activeReminders.find((reminder) => reminder.kind === "relative" && reminder.relativeMinutes === minutes);
  const pending = createReminder.isPending || deleteReminders.isPending;
  const summary = activeReminders.length
    ? whenFormat.format(new Date(activeReminders[0].remindAt)) + (activeReminders.length > 1 ? ` +${activeReminders.length - 1}` : "")
    : reminders.isLoading ? "Loading…" : reminders.isError ? "Could not load" : "Off";

  function toggleRelativeReminder(minutes: number) {
    const existing = relativeReminder(minutes);
    if (existing) deleteReminders.mutate([existing.id]);
    else createReminder.mutate({ kind: "relative", relativeMinutes: minutes });
  }

  function addCustomReminder() {
    if (!customReady) {
      return;
    }
    createReminder.mutate({ kind: "absolute", remindAt: new Date(`${customDate}T${customTime}`).toISOString() });
  }

  function addCustomRelativeReminder() {
    if (!customMinutesReady || parsedCustomMinutes === null) {
      return;
    }
    toggleRelativeReminder(parsedCustomMinutes);
  }

  return (
    <section className="reminder-card" aria-label="Task reminders">
      <button
        type="button"
        className={`reminder-toggle${activeReminders.length ? " on" : ""}`}
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={() => setExpanded((current) => !current)}
      >
        {activeReminders.length ? <BellRing size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
        <span>Reminder: {summary}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {expanded ? <div className="reminder-body" id={bodyId}>
      {reminders.isError ? <p className="reminder-message failed" role="alert">Reminders could not load. <button type="button" onClick={() => void reminders.refetch()}>Retry</button></p> : null}
      <p className="helper-copy">
        <Bot size={14} /> Poke stays off until you choose a reminder. Select when it should message you; select the same option again to remove it, or choose Off to remove them all.
      </p>
      <div className="reminder-presets" aria-label="Poke reminder timing">
        <button
          type="button"
          className={activeReminders.length ? "" : "active"}
          aria-pressed={!activeReminders.length}
          disabled={!activeReminders.length || pending}
          onClick={() => deleteReminders.mutate(activeReminders.map((reminder) => reminder.id))}
        >
          <BellOff size={13} /> Off
        </button>
        {[{ label: "At time", minutes: 0 }, { label: "10 min", minutes: 10 }, { label: "30 min", minutes: 30 }, { label: "1 hour", minutes: 60 }, { label: "1 day", minutes: 1440 }].map((preset) => {
          const selected = Boolean(relativeReminder(preset.minutes));
          return (
            <button
              key={preset.minutes}
              type="button"
              className={selected ? "active" : ""}
              aria-pressed={selected}
              disabled={!canUseRelative || pending}
              onClick={() => toggleRelativeReminder(preset.minutes)}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      <div className="reminder-offset">
        <label htmlFor={`reminder-offset-${task.id}`}>Custom</label>
        <input
          id={`reminder-offset-${task.id}`}
          type="number"
          min={0}
          max={525600}
          step={1}
          inputMode="numeric"
          value={customMinutes}
          placeholder="45"
          aria-label="Minutes before due"
          disabled={!canUseRelative || pending}
          onChange={(event) => setCustomMinutes(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") addCustomRelativeReminder();
          }}
        />
        <span>min before</span>
        <button
          type="button"
          aria-label="Set custom reminder"
          disabled={!canUseRelative || !customMinutesReady || pending}
          onClick={addCustomRelativeReminder}
        >
          Set
        </button>
      </div>
      <div className="reminder-scheduler capture-scheduler">
        <div className="scheduler-chips">
          <SchedulerChip
            icon={<CalendarDays size={15} />}
            label={customDate ? captureDateLabel(customDate) : null}
            open={openPanel === "date"}
            ariaLabel={customDate ? `Reminder date: ${captureDateLabel(customDate)}` : "Pick a reminder date"}
            onClick={() => setOpenPanel((current) => (current === "date" ? null : "date"))}
          />
          <SchedulerChip
            icon={<Clock3 size={15} />}
            label={customTime ? captureTimeLabel(customTime) : null}
            open={openPanel === "time"}
            ariaLabel={customTime ? `Reminder time: ${captureTimeLabel(customTime)}` : "Pick a reminder time"}
            onClick={() => setOpenPanel((current) => (current === "time" ? null : "time"))}
          />
          <button type="button" className="reminder-add" disabled={!customReady || pending} onClick={addCustomReminder}>Add</button>
        </div>
        <AnimatePresence initial={false}>
          {openPanel ? (
            <motion.div key="tray" className="scheduler-tray" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.drawer}>
              <AnimatePresence initial={false} mode="popLayout">
                <motion.div key={openPanel} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={springs.snappy}>
                  {openPanel === "date" ? (
                    <DatePanel value={customDate} onPick={(date) => { setCustomDate(date); setOpenPanel("time"); }} onClear={() => setCustomDate("")} />
                  ) : (
                    <TimePanel value={customTime} onPick={(time, done) => { setCustomTime(time); if (done) { setOpenPanel(null); } }} onClear={() => setCustomTime("")} />
                  )}
                </motion.div>
              </AnimatePresence>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      {!canUseRelative ? <p className="helper-copy">Add a due date and time to choose an at-time or before-due reminder.</p> : null}
      {activeReminders.map((reminder) => {
        const reminderTime = new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(reminder.remindAt));

        return (
          <div className="scheduled-reminder" key={reminder.id}>
            <span>{reminderTime}</span>
            <div className="scheduled-reminder-actions">
              <small>{reminder.kind === "relative" ? `${leadLabel(reminder.relativeMinutes ?? 0)} · Poke` : "Custom time · Poke"}</small>
              <button
                type="button"
                onClick={() => deleteReminders.mutate([reminder.id])}
                disabled={pending}
                aria-label={`Turn off Poke reminder scheduled for ${reminderTime}`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        );
      })}
      {message ? <p className={`reminder-message${message.failed ? " failed" : ""}`} role={message.failed ? "alert" : "status"}>{message.text}</p> : null}
      </div> : null}
    </section>
  );
}
