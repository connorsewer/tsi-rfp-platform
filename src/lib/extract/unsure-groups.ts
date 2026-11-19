import type { Db } from "@/lib/domain/db";
import { fileOfRows, listStates } from "./list-confirm";
import { inDocumentOrder, isHeading } from "./outline";
import { textOpenRows } from "./text-check";

/**
 * The unsure rows of an RFP, grouped by Signet's guess, for Start's one-press groups (upload-to-draft plan, P2). The
 * group sizes add up to `unsureOf` over the RFP's files, as Start counts it: a row counts once for its kind and once
 * more if its scanned words are unchecked, so it can be in a kind group and in the words group.
 *
 * - A row the reads split on is listed as a question; Signet's guess is the other read's kind (on live, writers chose
 *   it for 85% of such rows without a place to answer, 11-19).
 * - A row whose words mark a duty on the bidder (D-208) is guessed an instruction.
 * - `lessSureIds`: rows whose words read like a request for an answer ("Describe…", "…?"), listed first so a person
 *   looks at them before a group press.
 * - Scanned words nobody checked have no kind guess (`guess: null`): a person checks the words.
 *
 * A group press is a person's act (changeRequirementKinds); Signet never applies a group. Ordered by size.
 */
export interface UnsureGroup {
  guess: "question" | "instruction" | "boilerplate" | "heading" | null;
  /** Why these rows are unsure: the reads differ on question or not, a duty in the words, or unchecked scanned words. */
  reason: "reads_differ" | "duty_words" | "scanned_words";
  rowIds: string[];
  lessSureIds: string[];
}

const ASKS = /^\s*(?:\S+\s+)?(?:describe|explain|provide|list|identify|detail|discuss|outline|confirm|indicate|state)\b|\?\s*$/i;

export function unsureGroups(db: Db, rfp_id: string): UnsureGroup[] {
  const files = new Set(listStates(db, rfp_id).map((s) => s.package_item_id));
  const rows = inDocumentOrder(db, rfp_id).filter((r) => !isHeading(r));
  const fileOf = fileOfRows(db, rfp_id, rows);
  const groups = new Map<string, UnsureGroup>();
  const add = (key: string, g: Omit<UnsureGroup, "rowIds" | "lessSureIds">, id: string, lessSure: boolean) => {
    const at = groups.get(key) ?? { ...g, rowIds: [], lessSureIds: [] };
    at.rowIds.push(id);
    if (lessSure) at.lessSureIds.push(id);
    groups.set(key, at);
  };
  for (const r of rows) {
    if (!r.second_read_kind || !files.has(fileOf.get(r.requirement_id) ?? "")) continue;
    const asks = ASKS.test(r.requirement_text);
    if (r.kind === "question") {
      const guess = r.second_read_kind === "furniture" ? "boilerplate" : (r.second_read_kind as UnsureGroup["guess"]);
      add(`reads:${guess}`, { guess, reason: "reads_differ" }, r.requirement_id, asks);
    } else add(`duty:${r.second_read_kind}`, { guess: r.second_read_kind as UnsureGroup["guess"], reason: "duty_words" }, r.requirement_id, asks);
  }
  for (const [id, file] of textOpenRows(db, rfp_id)) if (file && files.has(file)) add("scan", { guess: null, reason: "scanned_words" }, id, false);
  return [...groups.values()].sort((a, b) => b.rowIds.length - a.rowIds.length);
}
