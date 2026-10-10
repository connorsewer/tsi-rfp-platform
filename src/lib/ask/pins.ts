import type { ReadItem } from "./items";

// R2: kept apart from items.ts so blocks.ts and the store can use it without importing the tools (items.ts reads through `fit`).

/** The data part a message's pins ride on, as they read when it was sent. */
export const ITEMS_PART = "data-items";

/**
 * The pins in a saved items part that read: only these count as read, for citations and tables. A
 * pin that read as `NOT_FOUND` names an id and a page nobody read, so it gives neither.
 */
export function pinsRead(part: unknown): ReadItem[] {
  const items = (part as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? (items as ReadItem[]).filter((i) => i && typeof i === "object" && "data" in i && typeof i.path === "string") : [];
}
