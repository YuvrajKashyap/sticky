"use client";

import { HighlightText } from "./HighlightText";
import { AnimatedNumber, springs } from "@/components/sticky/motion";
import type { StickyPausedRoutine, StickyTask } from "@/types/sticky";
import { AnimatePresence, motion } from "framer-motion";
import { Archive, ChevronRight, Pause, Play, Trash2, Undo2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

const FREQUENCY_LABELS: Record<StickyPausedRoutine["frequency"], string> = {
  daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly", custom: "Custom repeat",
};

function Pile({ className = "", label, listLabel, count, open, onToggle, listId, children }: {
  className?: string;
  label: string;
  listLabel: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  listId: string;
  children: ReactNode;
}) {
  return (
    <section className={`completed-pile ${className}`} aria-label={listLabel}>
      <button className="completed-toggle" type="button" onClick={onToggle} aria-expanded={open} aria-controls={listId}>
        <motion.span className="completed-chevron" aria-hidden="true" initial={false} animate={{ rotate: open ? 90 : 0 }} transition={springs.snappy}>
          <ChevronRight size={17} />
        </motion.span>
        <span>{label}</span>
        <AnimatedNumber value={count} className="completed-count" />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={listId}
            className="completed-list"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 38 }}
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

const rowMotion = {
  layout: true,
  initial: { opacity: 0, y: -8 },
  animate: { opacity: 1, y: 0 },
  transition: springs.snappy,
};

/** Repeating tasks on hold. They wait here until they are resumed. */
export function PausedPile({ listName, routines, searchQuery, onResume }: {
  listName: string;
  routines: StickyPausedRoutine[];
  searchQuery: string;
  onResume: (ruleId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!routines.length) return null;
  return (
    <Pile className="paused-pile" label="Paused" listLabel={`${listName} paused tasks`} count={routines.length} open={open} onToggle={() => setOpen((value) => !value)} listId={listId}>
      {routines.map((routine) => (
        <motion.div key={routine.id} className="completed-row paused-row" {...rowMotion}>
          <span className="paused-mark" aria-hidden="true"><Pause size={13} /></span>
          <span className="paused-title">
            <HighlightText text={routine.title} query={searchQuery} />
            <small>{FREQUENCY_LABELS[routine.frequency]}</small>
          </span>
          <button type="button" className="paused-resume" onClick={() => onResume(routine.id)} aria-label={`Resume ${routine.title}`}>
            <Play size={13} aria-hidden="true" /> Resume
          </button>
        </motion.div>
      ))}
    </Pile>
  );
}

export function CompletedPile({ active, listName, listId, tasks, count, open, ready, searchQuery, onToggle, onRestore, onOpen, onDelete, onClear }: {
  active: boolean;
  listName: string;
  listId: string;
  tasks: StickyTask[];
  count: number;
  open: boolean;
  ready: boolean;
  searchQuery: string;
  onToggle: () => void;
  onRestore: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onClear: () => void;
}) {
  return (
    <Pile label="Completed" listLabel={active ? "Completed tasks" : `${listName} completed tasks`} count={count} open={open && ready} onToggle={onToggle} listId={listId}>
      {tasks.map((task) => (
        <motion.div key={task.id} className="completed-row" {...rowMotion}>
          <button type="button" className="completed-check" onClick={() => onRestore(task.id)} aria-label={`Restore ${task.title}`}>
            <Undo2 size={14} />
          </button>
          <button type="button" className="completed-title" onClick={() => onOpen(task.id)}>
            <HighlightText text={task.title} query={searchQuery} />
          </button>
          <button type="button" className="icon-chip subtle" onClick={() => onDelete(task.id)} aria-label={`Delete ${task.title}`}>
            <Trash2 size={14} />
          </button>
        </motion.div>
      ))}
      {active && tasks.length ? (
        <button className="clear-completed" type="button" onClick={onClear}><Archive size={15} /> Clear completed</button>
      ) : null}
    </Pile>
  );
}
