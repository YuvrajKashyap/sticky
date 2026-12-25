"use client";

import { useId, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AlertCircle, Trash2, X } from "lucide-react";
import { draftProblems, moveDraftStart, shiftDayKey, type DraftProblem, type EventDraft } from "@/lib/sticky/calendar-schedule";
import type { StickyColor } from "@/types/sticky";
import { springs } from "../motion";
import { useDialogFocus } from "../useDialogFocus";
import { useCalendarReducedMotion } from "./shared";

const EVENT_COLORS: StickyColor[] = [
  "sky", "azure", "violet", "magenta", "rose", "coral", "ember", "sun", "lime", "mint", "teal", "ink",
];

type EventEditorProps = {
  draft: EventDraft;
  /** Why the last save or delete failed, in plain words. */
  error: string | null;
  onChange: (draft: EventDraft) => void;
  onClose: () => void;
  onSave: () => void;
  onDelete: () => void;
  saving: boolean;
  deleting: boolean;
};

export function EventEditor({ draft, error, onChange, onClose, onSave, onDelete, saving, deleting }: EventEditorProps) {
  const reduceMotion = useCalendarReducedMotion();
  const problemsId = useId();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Reasons appear once someone tries to save; a broken time range shows right away.
  const [attempted, setAttempted] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const problems = draftProblems(draft);
  const problemFor = (field: DraftProblem["field"]) => problems.find((problem) => problem.field === field && (attempted || field === "end"));
  const shownProblems = (["title", "start", "end"] as const).flatMap((field) => problemFor(field) ?? []);
  useDialogFocus(formRef, true, onClose, titleRef);

  const set = (patch: Partial<EventDraft>) => onChange({ ...draft, ...patch });
  const invalid = (field: DraftProblem["field"]) => (problemFor(field) ? { "aria-invalid": true, "aria-describedby": problemsId } : {});

  function submit() {
    if (saving || deleting) return;
    setAttempted(true);
    if (!problems.length) {
      onSave();
      return;
    }
    formRef.current?.querySelector<HTMLElement>(`[data-field="${problems[0].field}"]`)?.focus();
  }

  return (
    <motion.div
      className="cal-sheet-backdrop"
      role="presentation"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.16 } }}
      transition={{ duration: 0.22 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.form
        ref={formRef}
        tabIndex={-1}
        noValidate
        className={`cal-sheet color-${draft.color ?? "default"}`}
        role="dialog"
        aria-modal="true"
        aria-label={draft.id ? "Edit calendar event" : "Create calendar event"}
        initial={reduceMotion ? false : { opacity: 0, y: 28, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduceMotion ? undefined : { opacity: 0, y: 16, scale: 0.98 }}
        transition={reduceMotion ? { duration: 0 } : springs.drawer}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <span className="cal-sheet-seam" aria-hidden="true" />
        <header className="cal-sheet-head">
          <div>
            <p>{draft.repeating ? "Edit repeating event" : draft.id ? "Edit event" : "Reserve time"}</p>
            <h3>{draft.title.trim() || "Untitled event"}</h3>
          </div>
          <button type="button" className="cal-sheet-close" onClick={onClose} aria-label="Close event editor">
            <X size={17} />
          </button>
        </header>

        {draft.repeating ? <p className="cal-sheet-note">Changes apply to every occurrence. Times are in {draft.timezone}.</p> : null}

        <label className={`cal-field cal-field-title${problemFor("title") ? " invalid" : ""}`}>
          <span>Title</span>
          <input
            ref={titleRef}
            data-field="title"
            required
            {...invalid("title")}
            maxLength={240}
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
            placeholder="Focus block, appointment, workout…"
          />
        </label>

        <div className="cal-sheet-row">
          <div className="cal-segmented cal-sheet-toggle" role="group" aria-label="Event length">
            {[
              { value: false, label: "Timed" },
              { value: true, label: "All day" },
            ].map((option) => (
              <button
                key={String(option.value)}
                type="button"
                className={draft.allDay === option.value ? "active" : ""}
                aria-pressed={draft.allDay === option.value}
                onClick={() => set({ allDay: option.value })}
              >
                {draft.allDay === option.value ? (
                  <motion.span className="cal-segmented-pill" layoutId="cal-sheet-length" transition={reduceMotion ? { duration: 0 } : springs.snappy} aria-hidden="true" />
                ) : null}
                <span className="cal-segmented-label">{option.label}</span>
              </button>
            ))}
          </div>
          <div className="cal-segmented cal-sheet-toggle" role="group" aria-label="Availability">
            {[
              { value: "opaque", label: "Busy" },
              { value: "transparent", label: "Free" },
            ].map((option) => (
              <button
                key={option.value}
                type="button"
                className={draft.transparency === option.value ? "active" : ""}
                aria-pressed={draft.transparency === option.value}
                onClick={() => set({ transparency: option.value as EventDraft["transparency"] })}
              >
                {draft.transparency === option.value ? (
                  <motion.span className="cal-segmented-pill" layoutId="cal-sheet-avail" transition={reduceMotion ? { duration: 0 } : springs.snappy} aria-hidden="true" />
                ) : null}
                <span className="cal-segmented-label">{option.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className={`cal-sheet-when${draft.allDay ? " all-day" : ""}`}>
          <label className={`cal-field${problemFor("start") ? " invalid" : ""}`}>
            <span>{draft.allDay ? "First day" : "Starts"}</span>
            <input required type="date" data-field="start" value={draft.date} onChange={(event) => onChange(moveDraftStart(draft, { date: event.target.value }))} {...invalid("start")} />
          </label>
          {draft.allDay ? null : (
            <label className={`cal-field${problemFor("start") ? " invalid" : ""}`}>
              <span>Start time</span>
              <input required type="time" value={draft.startTime} onChange={(event) => onChange(moveDraftStart(draft, { startTime: event.target.value }))} {...invalid("start")} />
            </label>
          )}
          <label className={`cal-field${problemFor("end") ? " invalid" : ""}`}>
            <span>{draft.allDay ? "Last day" : "Ends"}</span>
            <input required type="date" data-field="end" min={draft.date || undefined} value={draft.endDate} onChange={(event) => set({ endDate: event.target.value })} {...invalid("end")} />
          </label>
          {draft.allDay ? null : (
            <label className={`cal-field${problemFor("end") ? " invalid" : ""}`}>
              <span>End time</span>
              <input required type="time" value={draft.endTime} onChange={(event) => set({ endTime: event.target.value })} {...invalid("end")} />
            </label>
          )}
        </div>

        <div className="cal-field">
          <span>Color</span>
          <div className="cal-swatches" role="radiogroup" aria-label="Event color">
            {EVENT_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={draft.color === color}
                aria-label={color}
                className={`cal-swatch color-${color}${draft.color === color ? " active" : ""}`}
                onClick={() => set({ color: draft.color === color ? null : color })}
              />
            ))}
          </div>
        </div>

        <div className="cal-sheet-row">
          <label className="cal-field">
            <span>Location</span>
            <input maxLength={500} value={draft.location} onChange={(event) => set({ location: event.target.value })} placeholder="Optional" />
          </label>
          <label className="cal-field cal-field-status">
            <span>Status</span>
            <select value={draft.status} onChange={(event) => set({ status: event.target.value as EventDraft["status"] })}>
              <option value="confirmed">Confirmed</option>
              <option value="tentative">Tentative</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
        </div>

        <label className="cal-field">
          <span>Details</span>
          <textarea maxLength={20_000} rows={3} value={draft.details} onChange={(event) => set({ details: event.target.value })} placeholder="Anything worth remembering about this block" />
        </label>

        {shownProblems.length || error ? (
          <div className="cal-sheet-problems" id={problemsId} role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <div>
              {error ? <p>{error}</p> : null}
              {shownProblems.map((problem) => (
                <p key={problem.field}>
                  {problem.message}
                  {problem.nextDayFixes ? (
                    <button type="button" onClick={() => set({ endDate: shiftDayKey(draft.date, 1) })}>
                      End the next day
                    </button>
                  ) : null}
                </p>
              ))}
            </div>
          </div>
        ) : null}

        <footer className="cal-sheet-foot">
          {draft.id ? (
            <button
              type="button"
              className={`cal-sheet-delete${confirmDelete ? " armed" : ""}`}
              disabled={deleting}
              onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}
              onBlur={() => setConfirmDelete(false)}
            >
              <Trash2 size={14} />
              {deleting ? "Deleting…" : confirmDelete ? (draft.repeating ? "Delete entire series" : "Confirm delete") : "Delete"}
            </button>
          ) : (
            <span />
          )}
          <div>
            <button type="button" className="cal-sheet-cancel" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="cal-sheet-save" disabled={saving || deleting}>
              {saving ? "Saving…" : draft.id ? "Save changes" : "Reserve"}
            </button>
          </div>
        </footer>
      </motion.form>
    </motion.div>
  );
}
