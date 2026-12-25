import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

type Layer = { node: () => HTMLElement | null; escape: () => void };
/** Open dialogs, oldest first: only the top one answers Escape and Tab. */
const layers: Layer[] = [];

function onKeyDown(event: KeyboardEvent) {
  const top = layers.at(-1);
  const node = top?.node();
  if (!top || !node) return;
  // Something opened on top of this dialog (search, a native dialog) runs itself.
  const other = (event.target as Element | null)?.closest?.('[role="dialog"], [role="alertdialog"], dialog[open]');
  if (other && !node.contains(other) && !other.contains(node)) return;
  if (event.key === "Escape") {
    // The dialog owns this press; nothing behind it should close as well.
    event.preventDefault();
    event.stopImmediatePropagation();
    top.escape();
    return;
  }
  if (event.key !== "Tab") return;
  const stops = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((stop) => stop.getClientRects().length > 0);
  if (!stops.length) {
    event.preventDefault();
    node.focus();
    return;
  }
  const outside = !node.contains(document.activeElement);
  const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
  if (outside || document.activeElement === edge || document.activeElement === node) {
    if (!outside && document.activeElement === node && !event.shiftKey) return;
    event.preventDefault();
    (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
  }
}

/**
 * Modal keyboard behavior: Escape closes, Tab stays inside, and focus goes back
 * to whatever opened the dialog. Pass `initialFocus` to choose the first stop.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean, onEscape: () => void, initialFocus?: RefObject<HTMLElement | null>) {
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  });

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement && !ref.current?.contains(document.activeElement) ? document.activeElement : null;
    const dialog = ref.current;
    const layer: Layer = { node: () => ref.current, escape: () => escape.current() };
    layers.push(layer);
    if (layers.length === 1) window.addEventListener("keydown", onKeyDown, true);
    if (!ref.current?.contains(document.activeElement)) (initialFocus?.current ?? ref.current)?.focus({ preventScroll: true });
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      if (!layers.length) window.removeEventListener("keydown", onKeyDown, true);
      // Leave focus alone when closing handed it to something new. A dialog that
      // animates out still holds focus at this point.
      const active = document.activeElement;
      const idle = !active || active === document.body || dialog?.contains(active);
      if (idle && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, ref, initialFocus]);
}
