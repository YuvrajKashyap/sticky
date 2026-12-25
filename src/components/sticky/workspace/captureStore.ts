"use client";

import { useSyncExternalStore } from "react";
import type { QuickCaptureDraft } from "./types";
import { markUnsavedDraft } from "./useDraft";

export type CaptureState = { title: string; draft: QuickCaptureDraft; expanded: boolean };

const EMPTY: CaptureState = {
  title: "",
  draft: { details: "", dueDate: "", dueTime: "", repeat: null },
  expanded: false,
};

/**
 * The text in the add-task box. It lives outside the board so that typing only
 * redraws the box, and so a draft survives switching lists.
 */
export function createCaptureStore() {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<CaptureState>) => {
    state = { ...state, ...patch };
    markUnsavedDraft("quick-capture", Boolean(state.title.trim()));
    listeners.forEach((listener) => listener());
  };
  return {
    get: () => state,
    set,
    clear: () => set(EMPTY),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type CaptureStore = ReturnType<typeof createCaptureStore>;

export function useCapture(store: CaptureStore) {
  return useSyncExternalStore(store.subscribe, store.get, () => EMPTY);
}
