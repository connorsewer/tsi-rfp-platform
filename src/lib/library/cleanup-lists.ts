import type { CleanupFlag } from "./cleanup";

/**
 * Nikki's owner rule for library cleanup: each person works the entries carrying their flags.
 * The lists run in her order, and an entry goes to the first list that holds any of its flags,
 * so it is on exactly one. The split lives only here; the entry owner is the subject-area owner
 * and is not touched. Flags on no list (no recorded use, not in last export, needs its pictures)
 * wait for later.
 */
export interface CleanupList {
  /** The list's id in links and saved views (`?list=joanna`). It stays as first written, so old links keep working; `name` is what people read. */
  key: string;
  /** Who works it, as the team says it; the Library shows it as the list's name. */
  name: string;
  flags: readonly CleanupFlag[];
}

export const CLEANUP_LISTS: readonly CleanupList[] = [
  { key: "joanna", name: "Joana", flags: ["one_client", "facts", "conflict"] },
  { key: "neil", name: "Neil", flags: ["variant", "out_of_date", "no_answer", "folded"] },
];

/** The one list an entry with these flags is on, or null when none of its flags is on a list. */
export function cleanupListOf(flags: readonly string[]): string | null {
  return CLEANUP_LISTS.find((l) => l.flags.some((f) => flags.includes(f)))?.key ?? null;
}

/** "Joana", or the key itself for a list that no longer exists (an old link). */
export function cleanupListLabel(key: string): string {
  return CLEANUP_LISTS.find((l) => l.key === key)?.name ?? key;
}

/** Whether any of these lists works folded copies, which the Library otherwise leaves out. */
export function listsTakeFolded(keys: readonly string[] | undefined): boolean {
  return !!keys?.some((k) => CLEANUP_LISTS.find((l) => l.key === k)?.flags.includes("folded"));
}

/** What a list filter shows, in words: "Joana's cleanup list", or "2 cleanup lists". */
export function cleanupListWords(keys: readonly string[]): string {
  return keys.length === 1 ? `${cleanupListLabel(keys[0])}'s cleanup list` : `${keys.length} cleanup lists`;
}
