"use client";

import { useSyncExternalStore } from "react";
import type { ListContext } from "./reading";

/**
 * D-258 part 4. The cleanup list the Library is showing, as the entry page's link carries it. The
 * Library sets it; the preview (drawn by the shell, outside the Library) reads it for Open entry,
 * so both open the entry in the order the person sees.
 */
let current: ListContext | null = null;
const subs = new Set<() => void>();

export function setListFrom(next: ListContext | null) {
  current = next;
  subs.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export const useListFrom = () => useSyncExternalStore(subscribe, () => current, () => null);
