import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, facts_registry, type GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { cleanupFlags, type CleanupFlag } from "./cleanup";
import { keptFlags, textHash, type FactsCheckMark } from "./facts-check";

/**
 * Audit A-02. What a person should see before approving a library entry: the checks a draft gets,
 * run on the entry's current text where they cost nothing, and the stored reads of the cleanup
 * passes. The certification check is pure and always runs now. The registry number read needs Jev,
 * so it is the stored `facts_check` when it was read from this text, and says so when it wasn't.
 * No model is called here.
 */

export interface BeforeApprove {
  /** Blocked claims, figures the registry disagrees with, and certifications Compliance must confirm. */
  flags: GovernanceFlag[];
  /** Whether the stored registry read covers this text. */
  numbers: "read" | "older_text" | "never";
  /** One plain line per cleanup read that argues against approving as is. */
  notes: string[];
  /** A blocked claim or a contradicted figure: approving needs a note saying why. */
  blocking: boolean;
}

const NOTES: Partial<Record<CleanupFlag, string>> = {
  folded: "Says the same as another entry, which drafting uses instead.",
  conflict: "May give different facts from another entry for the same question.",
  no_answer: "Has no real answer: it is empty or only points elsewhere.",
  out_of_date: "Reads as out of date. Check the dates and figures.",
  one_client: "Reads as written for one client.",
  image_dependent: "Leans on its pictures, so check the pictures went with it.",
};

function certificationsRow(db: Db): string | undefined {
  const rows = db.select().from(facts_registry).where(eq(facts_registry.label, "Certifications")).all();
  return (rows.find((r) => r.source === "demo_overlay") ?? rows[0])?.value_text;
}

type Entry = Pick<typeof content_items.$inferSelect, "content_text_or_reference" | "metadata" | "last_reviewed_at"> & { content_hash?: string };

/** Pure over the row and the certifications row; `beforeApprove` reads the row from the db. */
export function beforeApproveFor(item: Entry, certifications?: string): BeforeApprove {
  const body = item.content_text_or_reference ?? "";
  const meta = (item.metadata ?? {}) as { facts_check?: FactsCheckMark };
  const stored = meta.facts_check;
  const numbers = !stored ? "never" : stored.text_hash === textHash(body) ? "read" : "older_text";
  const figures = numbers === "read" ? stored!.flags.filter((f) => f.kind === "number_check") : [];
  const flags = keptFlags([...certificationCheck(body, certifications), ...figures]);
  // The facts flag is this list; the rest are the cleanup reads a review hasn't settled yet.
  const notes = cleanupFlags({ metadata: item.metadata as Record<string, unknown> | null, last_reviewed_at: item.last_reviewed_at, content_hash: item.content_hash })
    .map((f) => NOTES[f])
    .filter((n): n is string => !!n);
  return { flags, numbers, notes, blocking: flags.some((f) => f.verdict === "blocked" || f.verdict === "red") };
}

export function beforeApprove(db: Db, content_item_id: string): BeforeApprove | null {
  const item = db
    .select({ content_text_or_reference: content_items.content_text_or_reference, metadata: content_items.metadata, last_reviewed_at: content_items.last_reviewed_at, content_hash: content_items.content_hash })
    .from(content_items)
    .where(eq(content_items.content_item_id, content_item_id))
    .get();
  return item ? beforeApproveFor(item, certificationsRow(db)) : null;
}

/** Many entries at once, for a queue: one certifications read. */
export function beforeApproveMany(db: Db, items: Array<Entry & { content_item_id: string }>): Map<string, BeforeApprove> {
  const row = certificationsRow(db);
  return new Map(items.map((i) => [i.content_item_id, beforeApproveFor(i, row)] as const));
}
