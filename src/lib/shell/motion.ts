/** "smooth" unless the person asked for less motion; JS scrolls skip the CSS reduced-motion rule. */
export function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || !window.matchMedia) return "auto";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/** A settle with a little give, for things that move into place: the stage underline, the RFP drawer (audit 2 P10). */
export const SPRING = "ease-[cubic-bezier(0.32,0.72,0,1)]";
