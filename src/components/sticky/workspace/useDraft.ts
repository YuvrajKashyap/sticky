"use client";

/* eslint-disable react-hooks/refs */

import { useCallback, useEffect, useId, useRef, useState } from "react";

const unsavedDrafts = new Set<string>();

/** True while a field holds typing that has not been handed to the workspace. */
export function hasUnsavedDrafts() {
  return unsavedDrafts.size > 0;
}

export function markUnsavedDraft(id: string, unsaved: boolean) {
  if (unsaved) unsavedDrafts.add(id);
  else unsavedDrafts.delete(id);
}

/**
 * Text being typed belongs to the person typing. Updates from elsewhere show up
 * only while the field is untouched, and leaving it any way at all (blur,
 * Escape, close, switching tasks) saves what was typed.
 */
export function useDraft(value: string, save: (next: string) => void, clean: (next: string) => string | null = (next) => next) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ draft, value, save, clean });
  latest.current = { ...latest.current, value, save, clean };

  const change = useCallback((next: string) => {
    latest.current.draft = next;
    unsavedDrafts.add(id);
    setDraft(next);
  }, [id]);

  const flush = useCallback(() => {
    const { draft: typed, value: current, save: commit, clean: normalize } = latest.current;
    unsavedDrafts.delete(id);
    if (typed === null) return;
    latest.current.draft = null;
    setDraft(null);
    const next = normalize(typed);
    if (next !== null && next !== current) commit(next);
  }, [id]);

  useEffect(() => flush, [flush]);

  return { value: draft ?? value, onChange: change, onBlur: flush };
}
