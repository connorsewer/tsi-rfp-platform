export function isLeaving(el: Element): boolean {
  return el.hasAttribute("data-closed") || el.hasAttribute("data-ending-style");
}
