"use client";

/* eslint-disable react-hooks/refs */

import { useCallback, useMemo, useRef, useState } from "react";
import { createId } from "@/lib/sticky/workspace-helpers";

export type Toast = {
  id: string;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
  /** Changes whenever the message does, so its countdown starts again. */
  revision: string;
};

export type ToastInput = Pick<Toast, "title" | "body" | "actionLabel" | "onAction">;

export type UndoEntry = { id: string; title: string; body?: string; run: () => void };

const NOTICE_MS = 5_200;
const UNDO_MS = 10_000;
const UNDO_LIMIT = 100;
const UNDO_TOAST_ID = "undo";

/**
 * Notices plus one undo history for the whole workspace. Undo always steps back
 * through changes in the order they were made, newest first, like Ctrl+Z.
 */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const historyRef = useRef<UndoEntry[]>([]);
  const undoLastRef = useRef<() => boolean>(() => false);

  const show = useCallback((toast: Omit<Toast, "revision">) => {
    setToasts((current) => {
      const next = { ...toast, revision: createId() };
      return current.some((item) => item.id === toast.id)
        ? current.map((item) => (item.id === toast.id ? next : item))
        : [...current.slice(-2), next];
    });
  }, []);

  const pushToast = useCallback((toast: ToastInput) => {
    setToasts((current) => {
      if (current.some((item) => item.title === toast.title && item.body === toast.body)) return current;
      return [...current.slice(-2), { ...toast, id: createId(), durationMs: NOTICE_MS, revision: createId() }];
    });
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const showEntry = useCallback((entry: UndoEntry) => show({
    id: UNDO_TOAST_ID,
    title: entry.title,
    body: entry.body,
    actionLabel: "Undo",
    onAction: () => { undoLastRef.current(); },
    durationMs: UNDO_MS,
  }), [show]);

  const recordUndo = useCallback((entry: UndoEntry, announce: boolean) => {
    historyRef.current = [...historyRef.current.slice(1 - UNDO_LIMIT), entry];
    if (announce) {
      showEntry(entry);
      return;
    }
    // A quiet edit never pops up on its own, but an Undo button already on
    // screen must describe the change it will really take back.
    setToasts((current) => current.map((item) => item.id === UNDO_TOAST_ID
      ? { ...item, title: entry.title, body: entry.body, actionLabel: "Undo", revision: createId() }
      : item));
  }, [showEntry]);

  /** Drops a change that never saved, so Undo cannot take back something else. */
  const forgetUndo = useCallback((id: string) => {
    historyRef.current = historyRef.current.filter((entry) => entry.id !== id);
  }, []);

  const undoLast = useCallback(() => {
    const entry = historyRef.current.at(-1);
    if (!entry) return false;
    historyRef.current = historyRef.current.slice(0, -1);
    entry.run();
    const next = historyRef.current.at(-1);
    show({
      id: UNDO_TOAST_ID,
      title: "Undone",
      body: entry.body ? `${entry.title}: ${entry.body}` : entry.title,
      actionLabel: next ? "Undo again" : undefined,
      onAction: next ? () => { undoLastRef.current(); } : undefined,
      durationMs: UNDO_MS,
    });
    return true;
  }, [show]);
  undoLastRef.current = undoLast;

  return useMemo(
    () => ({ toasts, pushToast, dismissToast, recordUndo, forgetUndo, undoLast }),
    [toasts, pushToast, dismissToast, recordUndo, forgetUndo, undoLast],
  );
}
