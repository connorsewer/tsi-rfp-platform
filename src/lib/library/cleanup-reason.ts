import type { GovernanceFlag } from "@/lib/domain/schema";
import { plainDetail } from "@/lib/tsi/governance-map";
import type { CleanupFlag } from "./cleanup";
import { CLEANUP_LISTS } from "./cleanup-lists";
import { keptFlags } from "./facts-flags";
import { titleParts } from "./reading";

/**
 * D-258 part 3. Why an entry is on a cleanup list, in one line under its row: what the pass found
 * for the flag that put it there. Pure, so the list load and the tests share it. A flag whose name
 * already says it all (Likely out of date, One client only) has no line.
 */

/** What the quality read found, in the entry page's words. */
export const QUALITY_WORDS: Record<string, string> = {
  empty: "No answer text. Drafting skips it.",
  pointer_only: "Only points elsewhere (“see attached”). Drafting skips it.",
};

/** A reason line fits one row line at the list's width; the entry page has the whole finding. */
export const REASON_MAX = 160;

type Meta = {
  refine?: { duplicate_of?: unknown; conflicts_with?: unknown; quality?: unknown };
  facts_check?: { flags?: GovernanceFlag[] };
  family?: { main_id?: unknown };
};

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s);

/** The other entry's question, as the list shows it: no area prefix, no closing mark. */
const named = (title: string | undefined) => (title ? `“${cut(titleParts(title).question.replace(/[.?!:;]+$/, ""), 80)}”` : null);

const idOf = (x: unknown): string | null => (typeof x === "string" ? x : x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string" ? (x as { id: string }).id : null);

export function cleanupReason(flag: CleanupFlag, metadata: unknown, titleOf: (id: string) => string | undefined): string | null {
  const m = (metadata ?? {}) as Meta;
  const other = (id: unknown) => {
    const i = idOf(id);
    return i ? named(titleOf(i)) : null;
  };
  let line: string | null = null;
  if (flag === "facts") {
    const f = keptFlags(m.facts_check?.flags ?? [])[0];
    if (f) line = `${f.verdict === "blocked" ? "May not be claimed" : f.verdict === "red" ? "Check this figure" : "Check this claim"}: ${plainDetail(f.detail)}`;
  } else if (flag === "no_answer") {
    const q = Array.isArray(m.refine?.quality) ? (m.refine.quality as unknown[]).find((x): x is string => typeof x === "string" && !!QUALITY_WORDS[x]) : undefined;
    if (q) line = QUALITY_WORDS[q];
  } else if (flag === "conflict") {
    const o = Array.isArray(m.refine?.conflicts_with) ? other(m.refine.conflicts_with[0]) : null;
    if (o) line = `Gives different facts from ${o}`;
  } else if (flag === "folded") {
    const o = other(m.refine?.duplicate_of);
    if (o) line = `Says the same as ${o}`;
  } else if (flag === "variant") {
    const o = other(m.family?.main_id);
    if (o) line = `A version of ${o}`;
  }
  return line ? cut(line, REASON_MAX) : null;
}

/** The flag that put an entry on its list: the list's first flag the entry carries, in Nikki's order. */
export function listFlag(list: string | null | undefined, open: readonly string[]): CleanupFlag | null {
  const l = CLEANUP_LISTS.find((x) => x.key === list);
  return l?.flags.find((f) => open.includes(f)) ?? null;
}
