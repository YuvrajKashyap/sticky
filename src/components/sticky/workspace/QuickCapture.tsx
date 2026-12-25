"use client";

import type * as React from "react";
import { type CaptureStore, useCapture } from "./captureStore";
import { CaptureScheduler } from "@/components/sticky/CaptureScheduler";
import { springs } from "@/components/sticky/motion";
import { parseQuickCaptureIntent } from "@/lib/sticky/quick-capture";
import type { StickyList } from "@/types/sticky";
import { AnimatePresence, motion } from "framer-motion";
import { CalendarDays, ChevronUp, Layers3, Plus } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

export function QuickCapture({ list, lists, store, inputRef, onPrepare, onSubmit }: {
  list: StickyList;
  lists: StickyList[];
  store: CaptureStore;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPrepare: () => void;
  onSubmit: (openCreated: boolean) => void;
}) {
  const { title, draft, expanded } = useCapture(store);
  const formRef = useRef<HTMLFormElement | null>(null);
  const intent = useMemo(() => parseQuickCaptureIntent(title, lists), [lists, title]);
  const hasTitle = Boolean(title.trim());

  useEffect(() => {
    if (!hasTitle) return;
    function commitOnOutsidePointerDown(event: PointerEvent) {
      const form = formRef.current;
      if (event.button === 0 && form && event.target instanceof Node && !form.contains(event.target)) onSubmit(false);
    }
    document.addEventListener("pointerdown", commitOnOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", commitOnOutsidePointerDown, true);
  }, [hasTitle, onSubmit]);

  return (
    <form
      ref={formRef}
      className={`quick-capture board-quick-capture${expanded ? " expanded" : ""}`}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(true);
      }}
    >
      <div className="capture-main">
        <div className="capture-icon"><Plus size={17} /></div>
        <input
          ref={inputRef}
          value={title}
          onChange={(event) => store.set({ title: event.target.value })}
          onFocus={() => {
            onPrepare();
            store.set({ expanded: true });
          }}
          placeholder="Add a task"
          aria-label="Quick add task"
        />
        <button type="submit" disabled={!intent.title.trim()} aria-label={`Add task to ${intent.listName ?? list.name}`}>Add</button>
      </div>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            className="capture-composer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 38 }}
          >
            <textarea
              value={draft.details}
              onChange={(event) => store.set({ draft: { ...draft, details: event.target.value } })}
              placeholder="Details"
              rows={2}
              aria-label="New task details"
            />
            <div className="capture-composer-row">
              <CaptureScheduler
                schedule={{ dueDate: draft.dueDate, dueTime: draft.dueTime, repeat: draft.repeat }}
                onChange={(next) => store.set({ draft: { ...store.get().draft, ...next } })}
              />
              <button type="button" className="capture-collapse" onClick={() => store.set({ expanded: false })} aria-label="Collapse task composer">
                <ChevronUp size={15} />
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {intent.dueDate || intent.dueTime || intent.listName ? (
          <motion.div
            className="quick-schedule-preview"
            aria-live="polite"
            initial={{ opacity: 0, y: -6, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.94 }}
            transition={springs.snappy}
          >
            {intent.dueDate || intent.dueTime ? <CalendarDays size={14} /> : <Layers3 size={14} />}
            {intent.listName ? <span>{intent.listName}</span> : null}
            {intent.dateLabel ? <span>{intent.dateLabel}</span> : null}
            {intent.timeLabel ? <span>{intent.timeLabel}</span> : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </form>
  );
}
