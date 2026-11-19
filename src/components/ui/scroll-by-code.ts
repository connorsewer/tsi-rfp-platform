/**
 * A pane scrolled by code, such as the page beside a list turning to the open row's words, carries this attribute
 * until the scroll ends, so a watcher of a person's scrolls can pass over it (the RFP header, CondenseOnScroll).
 */
export const SCROLLED_BY_CODE = "data-scrolled-by-code";

/** The pane's one live end: a newer call ends the older one first, so only the latest scroll takes the mark off. */
const ends = new WeakMap<HTMLElement, () => void>();

/**
 * Runs `run` (a scrollIntoView, a scrollTo) with `pane` marked until its scroll ends, or 1.5 s where a browser sends no
 * scrollend. When nothing needs to move, no scrollend comes and the pane stays marked the full 1.5 s, so a person's
 * scroll of that pane in that time does not fold the RFP header.
 */
export function scrollByCode(pane: HTMLElement | null, run: () => void) {
  if (!pane) return run();
  ends.get(pane)?.();
  pane.setAttribute(SCROLLED_BY_CODE, "");
  const timer = setTimeout(() => end(), 1_500);
  const end = () => {
    clearTimeout(timer);
    pane.removeEventListener("scrollend", end);
    if (ends.get(pane) !== end) return;
    ends.delete(pane);
    pane.removeAttribute(SCROLLED_BY_CODE);
  };
  ends.set(pane, end);
  pane.addEventListener("scrollend", end);
  run();
}
