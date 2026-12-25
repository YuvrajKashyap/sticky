"use client";

/* eslint-disable react-hooks/refs */

import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { markUnsavedDraft } from "./useDraft";

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">;

/** True for a real calendar date in a year someone would schedule. */
export function plausibleDate(value: string) {
  const year = Number(value.slice(0, 4));
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && year >= 2000 && year <= 2199;
}

export function clampNumber(value: string, min: number, max: number) {
  const parsed = Math.round(Number(value));
  return value.trim() && Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : null;
}

/**
 * An input that hands over its value once it is finished. Browsers report a
 * half-typed date ("0002-05-01") or an emptied box on every key, so typing is
 * held until Enter or leaving the field. Picking from a calendar or using the
 * arrows on a number applies right away.
 */
function useFinishedField({ value, finish }: { value: string; finish: (raw: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const typingRef = useRef(false);
  const latest = useRef({ draft, finish });
  latest.current = { draft, finish };

  function flush() {
    typingRef.current = false;
    const raw = latest.current.draft;
    markUnsavedDraft("finished-field", false);
    if (raw === null) return;
    latest.current.draft = null;
    setDraft(null);
    latest.current.finish(raw);
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);

  return {
    value: draft ?? value,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.value;
      latest.current.draft = raw;
      setDraft(raw);
      if (typingRef.current) markUnsavedDraft("finished-field", true);
      else flush();
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        flush();
        return;
      }
      if (/^[0-9]$/.test(event.key) || event.key === "Backspace" || event.key === "Delete") typingRef.current = true;
    },
    onPointerDown: () => { typingRef.current = false; },
    onBlur: flush,
  };
}

/** Clearing or mistyping keeps the current date, unless the date is optional. */
export function DateField({ value, onCommit, optional = false, ...props }: InputProps & {
  value: string | null;
  onCommit: (value: string | null) => void;
  optional?: boolean;
}) {
  const field = useFinishedField({
    value: value ?? "",
    finish: (raw) => {
      const next = raw || null;
      if (next === value || (next === null ? !optional : !plausibleDate(next))) return;
      onCommit(next);
    },
  });
  return <input {...props} type="date" max="2199-12-31" {...field} />;
}

export function TimeField({ value, onCommit, ...props }: InputProps & {
  value: string | null;
  onCommit: (value: string | null) => void;
}) {
  const current = value?.slice(0, 5) ?? "";
  const field = useFinishedField({ value: current, finish: (raw) => { if (raw !== current) onCommit(raw || null); } });
  return <input {...props} type="time" {...field} />;
}

export function NumberField({ value, min, max, onCommit, ...props }: InputProps & {
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const field = useFinishedField({
    value: String(value),
    finish: (raw) => {
      const next = clampNumber(raw, min, max);
      if (next !== null && next !== value) onCommit(next);
    },
  });
  return <input {...props} type="number" inputMode="numeric" min={min} max={max} {...field} />;
}
