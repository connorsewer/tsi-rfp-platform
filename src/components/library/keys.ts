const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** True when a single-key shortcut should stand down: typing in a field, or inside a dialog or menu. */
export function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName === "INPUT" && !NON_TEXT_INPUTS.has((el as HTMLInputElement).type)) return true;
  return !!el.closest("[role=dialog],[role=menu]");
}
