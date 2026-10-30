import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { recordEvent } from "@/lib/domain/events";
import { withoutReversed } from "@/lib/actions/reverse";

/**
 * D-151. The inventory's "Suspected missing" list, and a person clearing an item once it is handled
 * (found, asked for, or not needed). A handled item leaves the list, stays on the record, and a new
 * inventory that names it again under the same words doesn't bring it back. Undo reopens it.
 */

/** The same item in other spacing or case is the same item. */
export const missingKey = (item: string) => item.trim().toLowerCase().replace(/\s+/g, " ");

/** A suspected-missing item in fixed words: what's missing and where to look. */
export interface PlainMissing {
  line: string;
  look: string;
}

const PLAIN: Array<{ when: RegExp; numbered?: true } & PlainMissing> = [
  {
    when: /captur|partial|incomplete|truncat|unreadable|scanned|\bocr\b|not (?:fully )?(?:read|extracted)|cut off/i,
    line: "Some files may not have been read in full.",
    look: "Open each file under Files and check every page came through. Upload a clean copy where one did not.",
  },
  {
    when: /pric|cost (?:proposal|form|sheet)|rate (?:sheet|card|schedule)|fee schedule/i,
    line: "No pricing form came with the RFP.",
    look: "Check the buyer's portal for a pricing or cost form, or ask the buyer whether one is coming.",
  },
  { when: /addend|amendment/i, numbered: true, line: "An addendum may exist that is not in the files.", look: "Check the portal for addenda issued since the RFP was posted." },
  {
    when: /\bq\s*&\s*a\b|questions and answers|clarification/i,
    line: "The buyer's answers to questions are not in the files.",
    look: "Check the portal after the question deadline and add them under Files.",
  },
  { when: /contract|terms and conditions|\bmsa\b/i, line: "The contract or its terms are not in the files.", look: "Check the RFP's list of attachments and the portal." },
];

/**
 * The reader's item in fixed words when it is one of the usual kinds; null keeps its own words (a
 * document the RFP names reads plainly as it is).
 */
export function plainMissing(item: string): PlainMissing | null {
  const hit = PLAIN.find((p) => p.when.test(item));
  if (!hit) return null;
  // A numbered addendum keeps its numbers, so Addendum 2 and Addendum 3 are two rows, not one line twice.
  const n = hit.numbered ? addendumNumbers(item) : [];
  if (!n.length) return { line: hit.line, look: hit.look };
  const named = n.length === 1 ? `Addendum ${n[0]}` : `Addenda ${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
  return { line: `${named} ${n.length === 1 ? "is not" : "are not"} in the files.`, look: `Check the portal for ${named} and add ${n.length === 1 ? "it" : "them"} under Files.` };
}

/** "Addenda 1 and 2", "Addendum No. 3", "addenda 1-3": the numbers named, in order. */
function addendumNumbers(item: string): number[] {
  const list = /\b(?:addend(?:um|a)|amendments?)\s*(?:no\.?|nos\.?|number|#)?\s*(\d+(?:\s*(?:,|&|and|-|\u2013|through|to)\s*(?:#\s*)?\d+)*)/i.exec(item)?.[1];
  if (!list) return [];
  const out = new Set<number>();
  // An addendum number is short: "Addendum 1 to 2027-ITN-0008" names addendum 1, not a range to 2027.
  const short = (d: string) => d.length <= 2;
  for (const [i, [, a, b]] of [...list.matchAll(/(\d+)(?:\s*(?:-|\u2013|through|to)\s*(\d+))?/g)].entries()) {
    if (i > 0 && !short(a)) break;
    const from = Number(a);
    out.add(from);
    const to = b ? Number(b) : from;
    if (b && !(short(b) && to > from && to - from <= 9)) break;
    for (let k = from + 1; k <= to; k++) out.add(k);
  }
  return [...out].sort((x, y) => x - y);
}

/** Two of the reader's items that read as the same line are one row. */
export const shownAs = (item: string) => plainMissing(item)?.line ?? missingKey(item);

export interface HandledMissing {
  item: string;
  by: string;
  at: string;
  note: string | null;
}

export interface MissingState {
  open: string[];
  handled: HandledMissing[];
}

export function missingState(db: Db, rfp_id: string): MissingState {
  const inventory = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package.inventory_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const suspected = ((inventory?.metadata.suspected_missing as string[] | undefined) ?? []).filter((s) => typeof s === "string" && s.trim());
  const latest = new Map<string, typeof workflow_events.$inferSelect>();
  // A handling or reopening Undo this turn took back reads as never made, so the item is as it was before it.
  for (const e of withoutReversed(
    db
      .select()
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["package.missing_handled", "package.missing_reopened"])))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  )) {
    const item = e.metadata.item;
    if (typeof item === "string") latest.set(missingKey(item), e);
  }
  const rows = new Map<string, string[]>();
  for (const item of suspected) {
    const shown = shownAs(item);
    const same = rows.get(shown);
    if (!same) rows.set(shown, [item]);
    else if (!same.some((i) => missingKey(i) === missingKey(item))) same.push(item);
  }
  const open: string[] = [];
  const handled: HandledMissing[] = [];
  for (const items of rows.values()) {
    // The row reads as its newest handling or reopening, under any of the words behind it.
    const [item, e] = items
      .map((i) => [i, latest.get(missingKey(i))] as const)
      .reduce((a, b) => ((b[1]?.sequence ?? -1) > (a[1]?.sequence ?? -1) ? b : a));
    if (e?.event_type === "package.missing_handled") handled.push({ item, by: e.actor_id, at: e.event_at, note: e.reason });
    else open.push(item);
  }
  return { open, handled };
}

export type MissingResult = { ok: true; message: string } | { ok: false; message: string };

function record(db: Db, input: { rfp_id: string; item: string; actor_id: string; note?: string | null }, event_type: "package.missing_handled" | "package.missing_reopened"): MissingResult {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.s)) return { ok: false, message: "This RFP is closed." };
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "A named person clears an item." };
  const item = input.item.trim().slice(0, 300);
  if (!item) return { ok: false, message: "No item named." };
  recordEvent(db, {
    correlation_id: `missing-${input.rfp_id}`,
    rfp_id: input.rfp_id,
    event_type,
    actor_type: "user",
    actor_id,
    reason: input.note?.trim().slice(0, 300) || null,
    metadata: { item, key: missingKey(item) },
  });
  return { ok: true, message: event_type === "package.missing_handled" ? `"${item}" is handled.` : `"${item}" is back on the list.` };
}

export const handleMissing = (db: Db, input: { rfp_id: string; item: string; actor_id: string; note?: string | null }) => record(db, input, "package.missing_handled");
export const reopenMissing = (db: Db, input: { rfp_id: string; item: string; actor_id: string }) => record(db, input, "package.missing_reopened");
