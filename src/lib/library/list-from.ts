"use client";

import { useSyncExternalStore } from "react";
import type { ListContext } from "./reading";

/**
 * D-258 part 4. The cleanup list the Library is showing, as the entry page's link carries it. The
 * Library sets it; the preview (drawn by the shell, outside the Library) reads it for Open entry,
 * so both open the entry in the order the person sees.
 */
export interface ListFrom {
  from: ListContext;
  /** The rows' ids in the order shown, for the opened entry's place and the one after it. */
  ids: string[];
}

let current: ListFrom | null = null;
const subs = new Set<() => void>();

export function setListFrom(next: ListFrom | null) {
  current = next;
  subs.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

const useListFrom = () => useSyncExternalStore(subscribe, () => current, () => null);

/** The list context for an entry's link from the preview, or null outside a cleanup list. */
export function useListContext(id: string): ListContext | null {
  const shown = useListFrom();
  if (!shown) return null;
  const at = shown.ids.indexOf(id);
  return at < 0 ? shown.from : { ...shown.from, at, next: shown.ids[at + 1] };
}
