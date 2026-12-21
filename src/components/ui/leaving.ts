/**
 * Base UI keeps a closed popup (menu, dialog, sheet) in the page until its exit ends, at least one frame, and marks it
 * data-closed / data-ending-style meanwhile. Anything that asks "which popup is open now" counts only popups not leaving.
 */
export function isLeaving(el: Element): boolean {
  return el.hasAttribute("data-closed") || el.hasAttribute("data-ending-style");
}
