/** True while the person is typing, so letters and Ctrl+Z belong to the field. */
export function isTextField(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "range", "color"].includes(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable;
}

/** True while something on top of the workspace has the person's attention. */
export function isPopupOpen() {
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], .appearance-menu[open]'));
}

/** Focuses an element that may still be appearing, for up to about a second. */
export function focusWhenReady(find: () => HTMLElement | null) {
  const deadline = performance.now() + 1_000;
  const attempt = () => {
    const target = find();
    if (target) {
      target.scrollIntoView({ block: "center", inline: "nearest" });
      target.focus({ preventScroll: true });
    }
    if (document.activeElement !== target && performance.now() < deadline) window.requestAnimationFrame(attempt);
  };
  window.setTimeout(attempt, 0);
}
