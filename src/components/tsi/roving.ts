import type { KeyboardEvent } from "react";

/**
 * Design audit CS-14. Arrow keys, Home and End for a hand-built tab list or radio group:
 * focus moves to the next item and picks it, as in any tab list. The group is one tab stop,
 * so each item sets `tabIndex={selected ? 0 : -1}`.
 */
export function rovingKeys(e: KeyboardEvent<HTMLElement>, role: "tab" | "radio" = "tab") {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!step && e.key !== "Home" && e.key !== "End") return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(`[role=${role}]:not([disabled])`)];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (!items.length || at < 0) return;
  const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (at + step + items.length) % items.length;
  e.preventDefault();
  items[to].focus();
  items[to].click();
}
