/**
 * Whether an element is drawn now. `checkVisibility` where the browser has it; Safari before 17.4 does not, so there
 * an element with no boxes (display: none on it or above it) counts as hidden (D-332).
 */
export function shown(el: Pick<Element, "getClientRects"> & { checkVisibility?: () => boolean }): boolean {
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.getClientRects().length > 0;
}
