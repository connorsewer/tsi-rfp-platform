const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** True when a single-key shortcut should stand down: typing in a field, or inside a dialog or menu. */
export function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName === "INPUT" && !NON_TEXT_INPUTS.has((el as HTMLInputElement).type)) return true;
  return !!el.closest("[role=dialog],[role=menu]");
}

const ACTIVATABLE = "a[href],button,summary,input,select,textarea,[role=button],[role=link],[role=menuitem],[role=option],[role=radio],[role=tab],[role=checkbox]";

/**
 * True when Enter already means something where focus is: a button, a link, a control. A page's
 * plain-Enter "open the row" stands down then, so Enter on a form's submit button submits it
 * instead of reopening the row it just closed (design audit IX-10).
 */
export function activatable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.(ACTIVATABLE);
}
