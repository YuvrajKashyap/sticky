"use client";

import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { forwardRef, useEffect, useRef, useState } from "react";
import { springs } from "../motion";
import type { Toast } from "./useToasts";

export function ToastStack({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toast-stack" aria-live="polite">
      <AnimatePresence initial={false} mode="popLayout">
        {toasts.map((toast) => <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />)}
      </AnimatePresence>
    </div>
  );
}

/** Counts down only while nobody is pointing at it or focusing its buttons. */
const ToastItem = forwardRef<HTMLDivElement, { toast: Toast; onDismiss: (id: string) => void }>(
  function ToastItem({ toast, onDismiss }, ref) {
    const [held, setHeld] = useState(false);
    const remainingRef = useRef({ revision: "", ms: 0 });

    useEffect(() => {
      const remaining = remainingRef.current;
      if (remaining.revision !== toast.revision) {
        remaining.revision = toast.revision;
        remaining.ms = toast.durationMs;
      }
      if (held) return;
      const startedAt = Date.now();
      const timer = window.setTimeout(() => onDismiss(toast.id), remaining.ms);
      return () => {
        window.clearTimeout(timer);
        // Leave a moment to react after the pointer moves away.
        remaining.ms = Math.max(1_500, remaining.ms - (Date.now() - startedAt));
      };
    }, [held, onDismiss, toast.durationMs, toast.id, toast.revision]);

    return (
      <motion.div
        ref={ref}
        className="toast"
        role="group"
        aria-label={toast.body ? `${toast.title}: ${toast.body}` : toast.title}
        layout
        initial={{ opacity: 0, y: 22, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.96 }}
        transition={springs.paper}
        onPointerEnter={(event) => { if (event.pointerType === "mouse") setHeld(true); }}
        onPointerLeave={() => setHeld(false)}
        onFocus={(event) => { if (event.target.matches(":focus-visible")) setHeld(true); }}
        onBlur={() => setHeld(false)}
      >
        <div>
          <strong>{toast.title}</strong>
          {toast.body ? <p>{toast.body}</p> : null}
        </div>
        {toast.actionLabel && toast.onAction ? (
          <button type="button" onClick={toast.onAction}>
            {toast.actionLabel}
            <span className="sr-only"> {toast.title}</span>
          </button>
        ) : null}
        <button type="button" className="toast-close" onClick={() => onDismiss(toast.id)} aria-label={`Dismiss ${toast.title}`}>
          <X size={14} />
        </button>
      </motion.div>
    );
  },
);
