import { and, desc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { HEADING_PRINT, type HeadingPrint, type WorkflowEventType } from "@/lib/domain/enums";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { isHeadingPrint, PRINT_WORDS, type HeadingPrintView } from "./heading-print-words";
import { printLessons, type LearnedPrint } from "./learned";
import { headingPaths, inDocumentOrder, isHeading, type PrintOf } from "./outline";
import { sameKey, withoutLabel } from "./requirements";

/**
 * D-261. How each of the RFP's headings prints in the Word response. TSI's templates carry two sets of
 * heading styles: Word's Heading 1-3, which the table of contents lists, and TSI Heading 1-3, which show
 * the same hierarchy on the page and stay out of it. So a heading goes in the table of contents (as every
 * heading did before), prints inside the response only, or doesn't print: it still organizes Requirements
 * and Draft, and the questions under it print under the heading above.
 *
 * A heading takes, in order: what a person set on it; what a person set on the same words on another RFP
 * (as Triage calls carry, D-252); Not printed when it reads as the buyer's own context and no question sits under it (About the buyer,
 * Background, Purpose, Instructions, Evaluation, Terms, Reservation of Rights), which TSI's proposals
 * leave out (Nikki, 2026-10-20); else the table of contents. Only the first is stored. A heading with no
 * question under it never prints in any case (`headingsToWrite`).
 */

export { PRINT_WORDS, isHeadingPrint, printLine, type HeadingPrintView } from "./heading-print-words";

/** The buyer's own context, as the words a heading starts with. A longer heading matches only when the rest is a sentence the read ran on. */
const CONTEXT: string[][] = [
  "background",
  "background information",
  "project background",
  "purpose",
  "introduction",
  "instructions",
  "submission instructions",
  "proposal instructions",
  "instructions to proposers",
  "instructions to vendors",
  "instructions to offerors",
  "instructions to bidders",
  "evaluation",
  "evaluation criteria",
  "evaluation process",
  "evaluation and award",
  "terms and conditions",
  "general terms and conditions",
  "reservation of rights",
].map((p) => p.split(" "));

/** Words that make an "About …" heading a question about the bidder, not the buyer introducing itself. */
const ABOUT_US = new Set(["your", "you", "proposer", "proposers", "vendor", "vendors", "offeror", "bidder", "respondent", "firm", "company", "contractor", "us"]);

/** Words a heading needs after its context words to count as a heading with its first sentence run on ("Purpose Rhode Island's CHCs have…"). */
const RUN_ON = 6;

/** Whether a heading's words read as the buyer's own context: "About RIHCA", "Background", "6 Evaluation Criteria". */
export function readsAsContext(text: string, label?: string | null): boolean {
  const words = withoutLabel(text, label ?? null)
    .toLowerCase()
    .replace(/^[\s\d.:–—-]+/, "")
    .split(/[^a-z']+/)
    .filter(Boolean);
  if (!words.length) return false;
  // "About RIHCA", "About the Authority": the buyer introducing itself.
  // "About Your Company" asks about TSI, so it is a section TSI answers.
  if (words[0] === "about" && words.length <= 7 && !words.some((w) => ABOUT_US.has(w))) return true;
  return CONTEXT.some((p) => p.every((w, i) => words[i] === w) && (words.length === p.length || words.length - p.length >= RUN_ON));
}

type Row = typeof requirements.$inferSelect;

const DEFAULT_REASON = "The RFP's headings go in the table of contents.";
const CONTEXT_REASON = "It reads as the buyer's own background or instructions, which TSI's proposals leave out.";

const ANSWERED_REASON = "It reads as the buyer's own context, but questions sit under it, so it is a section TSI answers.";

/** A context heading with questions under it is a section TSI answers, so it stays in the table of contents (Connor, 20 Oct). */
function suggestion(r: Row, empty: boolean): { value: HeadingPrint; reason: string } {
  if (!readsAsContext(r.requirement_text, r.source_label)) return { value: "contents", reason: DEFAULT_REASON };
  return empty ? { value: "hidden", reason: CONTEXT_REASON } : { value: "contents", reason: ANSWERED_REASON };
}

/** Who last set each heading, from its own events: the column holds only the value. */
function setters(db: Db, rfp_id: string): Map<string, { by: string; at: string }> {
  const out = new Map<string, { by: string; at: string }>();
  const rows = db
    .select({ id: workflow_events.related_object_id, by: workflow_events.actor_id, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.heading_print_set")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const e of rows) if (e.id && !out.has(e.id)) out.set(e.id, { by: e.by, at: e.at });
  return out;
}

/** How every heading on the RFP prints, by requirement id. Other rows aren't in it. */
export function headingPrints(db: Db, rfp_id: string, opts: { rows?: Row[]; paths?: ReadonlyMap<string, Row[]>; roster?: Map<string, string> } = {}): Map<string, HeadingPrintView> {
  const rows = opts.rows ?? inDocumentOrder(db, rfp_id);
  const headings = rows.filter(isHeading);
  const out = new Map<string, HeadingPrintView>();
  if (!headings.length) return out;
  const paths = opts.paths ?? headingPaths(rows);
  const holds = new Set<string>();
  for (const r of rows) if (r.kind === "question") for (const h of paths.get(r.requirement_id) ?? []) holds.add(h.requirement_id);
  const lessons = printLessons(db, rfp_id);
  const who = headings.some((h) => h.heading_print) ? setters(db, rfp_id) : new Map<string, { by: string; at: string }>();
  for (const h of headings) {
    const empty = !holds.has(h.requirement_id);
    const s = suggestion(h, empty);
    const base = { suggested: s.value, reason: s.reason, by: null, at: null, rfp_name: null, empty };
    if (h.heading_print) {
      const w = who.get(h.requirement_id);
      out.set(h.requirement_id, { ...base, value: h.heading_print, from: "own", by: w ? actorName(w.by, opts.roster) : null, at: w?.at ?? null });
      continue;
    }
    const l: LearnedPrint | undefined = lessons.get(sameKey(h.requirement_text));
    if (l && isHeadingPrint(l.print)) {
      out.set(h.requirement_id, { ...base, value: l.print, from: "carried", by: actorName(l.by, opts.roster), at: l.at, rfp_name: l.rfp_name });
      continue;
    }
    out.set(h.requirement_id, { ...base, value: s.value, from: "suggested" });
  }
  return out;
}

/** The lookup the Word documents print by: a row that isn't a heading, or isn't in the map, prints as before. */
export function printOf(map: Map<string, Pick<HeadingPrintView, "value">>): PrintOf {
  return (id) => map.get(id)?.value ?? "contents";
}

export interface PrintResult {
  ok: boolean;
  message: string;
}

function write(db: Db, principal: Principal, r: Row, after: HeadingPrint | null, how: "changed" | "cleared") {
  db.update(requirements).set({ heading_print: after }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  appendEvent(db, principal, {
    rfp_id: r.rfp_id,
    event_type: "requirement.heading_print_set",
    previous_state: r.heading_print,
    new_state: after,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    // The words, so the same heading on the next RFP can take the same call (printLessons).
    metadata: { before: r.heading_print, after, how, text: r.requirement_text },
  });
}

/** How one heading prints, or none (`null`), which hands it back to a carried call or the default. */
export function setHeadingPrint(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; print: string | null }): PrintResult {
  const r = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.requirement_id, input.requirement_id), eq(requirements.rfp_id, input.rfp_id)))
    .get();
  if (!r || r.status === "not_applicable") return { ok: false, message: "That heading is no longer on the list. Reload and try again." };
  if (!isHeading(r)) return { ok: false, message: "Only a heading has a place in the proposal. Mark the row a heading first." };
  const after = input.print || null;
  if (after !== null && !isHeadingPrint(after)) return { ok: false, message: `Choose where it goes: ${HEADING_PRINT.map((p) => PRINT_WORDS[p]).join(", ")}.` };
  if (after === r.heading_print) return { ok: false, message: after ? `Nothing changed: it is already ${PRINT_WORDS[after].toLowerCase()}.` : "Nothing changed: nobody had set where it goes." };
  write(db, principal, r, after, after ? "changed" : "cleared");
  if (!after) return { ok: true, message: "It goes back to the suggestion." };
  return {
    ok: true,
    message: after === "hidden" ? "It is left out of the response. Its questions go under the heading above." : after === "inside" ? "It is in the response but not in the table of contents." : "It is in the table of contents.",
  };
}

/** A setting Ask made goes back to what it was, while the heading still has the one it was given. */
const reverseHeadingPrint: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: HeadingPrint | null; after?: HeadingPrint | null };
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!r || r.status === "not_applicable") return { ok: false, why: "That heading is no longer on the list, so there is nothing to put back." };
  if ((r.heading_print ?? null) !== (m.after ?? null)) return { ok: false, why: "Where it goes has changed since, so it stays as it is now." };
  db.update(requirements).set({ heading_print: m.before ?? null }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.heading_print_set",
    previous_state: r.heading_print,
    new_state: m.before ?? null,
    reason: UNDID,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { before: r.heading_print, after: m.before ?? null, how: "undone", text: r.requirement_text, ...reverses(e, by) },
  });
  return { ok: true };
};

export const HEADING_PRINT_REVERSERS = {
  "requirement.heading_print_set": reverseHeadingPrint,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
