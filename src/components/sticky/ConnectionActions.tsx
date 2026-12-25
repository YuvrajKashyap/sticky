"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, Unplug } from "lucide-react";

/** Copies text and says so on the button itself for a moment. */
export function CopyButton({ text, label, className, iconOnly, onCopied, onFailure }: {
  text: string;
  label: string;
  className?: string;
  iconOnly?: boolean;
  onCopied?: () => void;
  onFailure: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setCopied(false);
      onFailure();
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
    onCopied?.();
  }

  return (
    <button type="button" className={`${className ?? ""}${copied ? " copied" : ""}`.trim() || undefined} aria-label={iconOnly && !copied ? label : undefined} onClick={() => void copy()}>
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      <span aria-live="polite">{copied ? "Copied" : iconOnly ? null : label}</span>
    </button>
  );
}

/** The second step before a connection is cut off. Starts on the safe choice. */
export function DisconnectConfirm({ name, effect, pending, onCancel, onConfirm }: {
  name: string;
  effect: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    keep.current?.focus();
    keep.current?.closest(".connection-confirm")?.scrollIntoView({ block: "nearest" });
    return () => {
      if ((!document.activeElement || document.activeElement === document.body) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="connection-confirm" role="group" aria-label={`Disconnect ${name}?`}>
      <p><strong>Disconnect {name}?</strong> {effect}</p>
      <div>
        <button ref={keep} type="button" className="connection-secondary" disabled={pending} onClick={onCancel}>Keep connected</button>
        <button type="button" className="connection-danger" disabled={pending} onClick={onConfirm}>
          <Unplug size={14} aria-hidden="true" />{pending ? "Disconnecting…" : "Yes, disconnect"}
        </button>
      </div>
    </div>
  );
}

/** Makes a private key. Google access is its own choice and starts off. */
export function NewConnectionForm({ label, pending, onCreate }: { label: string; pending: boolean; onCreate: (withGoogle: boolean) => void }) {
  const [withGoogle, setWithGoogle] = useState(false);
  return (
    <div className="connection-inline-form connection-new">
      <label className="connection-google-choice">
        <input type="checkbox" checked={withGoogle} disabled={pending} onChange={(event) => setWithGoogle(event.target.checked)} />
        <span>Also allow Google Tasks and Calendar</span>
      </label>
      <button type="button" className="connection-primary" disabled={pending} onClick={() => onCreate(withGoogle)}>
        <KeyRound size={15} aria-hidden="true" />{pending ? "Creating…" : label}
      </button>
    </div>
  );
}
