"use client";

import type * as React from "react";
import { useDialogFocus } from "@/components/sticky/useDialogFocus";
import { COLORS, colorLabel } from "./labels";
import type { ConfirmRequest } from "./types";
import { ListColorWheel } from "@/components/sticky/AccentWheel";
import { springs } from "@/components/sticky/motion";
import type { StickyColor, StickyList } from "@/types/sticky";
import { motion } from "framer-motion";
import { Trash2, X } from "lucide-react";
import { useRef, useState } from "react";

export function ListEditorDialog({
  list,
  onClose,
  onSave,
}: {
  list: StickyList | "new";
  onClose: () => void;
  onSave: (name: string, color: StickyColor) => void;
}) {
  const [name, setName] = useState(list === "new" ? "" : list.name);
  const [color, setColor] = useState<StickyColor>(list === "new" ? "sun" : list.color);

  const dialogRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, true, onClose, nameRef);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave(name, color);
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <motion.form
        ref={dialogRef}
        className="sticky-dialog"
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-label={list === "new" ? "New list" : "Rename list"}
        initial={{ opacity: 0, y: 22, scale: 0.95, rotate: -0.6 }}
        animate={{ opacity: 1, y: 0, scale: 1, rotate: 0 }}
        transition={springs.paper}
      >
        <div className="details-head">
          <div>
            <p className="eyebrow">List</p>
            <h3>{list === "new" ? "New list" : "Rename list"}</h3>
          </div>
          <button className="icon-chip" type="button" onClick={onClose} aria-label="Close list editor">
            <X size={18} />
          </button>
        </div>
        <label className="detail-field title-field">
          <span>Name</span>
          <input ref={nameRef} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="color-picker-row">
          <ListColorWheel value={color} onChange={(next) => setColor(next as StickyColor)} />
          <div className="color-grid" aria-label="List color">
            {COLORS.map((item) => (
              <label key={item} className={`color-choice color-${item}`}>
                <input
                  type="radio"
                  name="list-color"
                  value={item}
                  checked={color === item}
                  onChange={() => setColor(item)}
                />
                <span>{colorLabel(item)}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="dialog-actions">
          <button className="secondary-action compact" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-action compact" type="submit" disabled={!name.trim()}>
            Save list
          </button>
        </div>
      </motion.form>
    </div>
  );
}

export function ConfirmDialog({
  request,
  onCancel,
}: {
  request: ConfirmRequest;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(dialogRef, true, onCancel, cancelRef);
  return (
    <div className="dialog-backdrop" role="presentation">
      <motion.div
        ref={dialogRef}
        className={`sticky-dialog confirm-dialog${request.alternative ? " has-choice" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        initial={{ opacity: 0, y: 22, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={springs.paper}
      >
        <div className="dialog-icon danger">
          <Trash2 size={24} />
        </div>
        <h3>{request.title}</h3>
        <p>{request.body}</p>
        <div className="dialog-actions">
          <button ref={cancelRef} className="secondary-action compact" type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            className={request.tone === "danger" ? "danger-action" : "primary-action compact"}
            type="button"
            onClick={request.onConfirm}
          >
            {request.actionLabel}
          </button>
          {request.alternative ? (
            <button className="danger-action" type="button" onClick={request.alternative.onConfirm}>{request.alternative.label}</button>
          ) : null}
        </div>
      </motion.div>
    </div>
  );
}
