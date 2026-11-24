import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { requirement_links, requirements } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { linkMatrixRow, onMatrix, unlinkMatrixRow } from "@/lib/export/matrix";
import { count } from "@/lib/format/count";

/**
 * D-567. A person, or Ask on a card the person presses, says which RFP rows an answer covers, many
 * at once. Each row gets a compliance matrix link to the answer (D-298), in one transaction; taking
 * them off again is `uncoverRows`, which leaves each link in the row's history like the matrix's own
 * Take off. Nothing here changes a row's words, place or kind.
 */

type Said = { ok: boolean; message: string };
type Requirement = typeof requirements.$inferSelect;

/** At most this many rows in one press: a section's worth, with room for a long one. */
export const COVER_MOST = 300;

export interface CoverInput {
  rfp_id: string;
  answer_id: string;
  requirement_ids: string[];
}

export interface CoverPlan {
  answer: Requirement;
  /** Rows that will be linked to the answer. */
  rows: Requirement[];
  /** Rows already covered by it, left as they are. */
  already: number;
}

/** What a cover would do, or why it can't. */
export function planCover(db: Db, input: CoverInput): CoverPlan | string {
  const ids = [...new Set(input.requirement_ids)];
  if (!ids.length) return "Select the rows the answer covers.";
  if (ids.length > COVER_MOST) return `Select at most ${COVER_MOST} rows at a time.`;
  const answer = db.select().from(requirements).where(and(eq(requirements.requirement_id, input.answer_id), eq(requirements.rfp_id, input.rfp_id))).get();
  if (!answer || answer.status === "not_applicable") return "That answer is no longer on the list. Reload and try again.";
  if (answer.kind !== "question") return "Only a question is an answer. Mark the row a question first, or add an answer under the heading.";
  if (ids.includes(answer.requirement_id)) return "An answer cannot cover itself. Leave it out of the rows.";
  const rows = db.select().from(requirements).where(and(eq(requirements.rfp_id, input.rfp_id), inArray(requirements.requirement_id, ids))).all();
  if (rows.length !== ids.length || rows.some((r) => r.status === "not_applicable")) return "A row selected is no longer on the list. Reload and try again.";
  const other = rows.find((r) => !onMatrix(r));
  if (other) return "An answer covers questions and instructions only. Leave headings, lead-ins and boilerplate out.";
  const standing = new Set(
    db
      .select({ id: requirement_links.requirement_id })
      .from(requirement_links)
      .where(and(eq(requirement_links.rfp_id, input.rfp_id), eq(requirement_links.answered_by_requirement_id, answer.requirement_id), isNull(requirement_links.removed_at)))
      .all()
      .map((l) => l.id),
  );
  const fresh = rows.filter((r) => !standing.has(r.requirement_id)).sort((a, b) => a.ordinal - b.ordinal);
  return { answer, rows: fresh, already: rows.length - fresh.length };
}

/** A row the matrix refused partway: the whole cover goes back. */
class CoverRefused extends Error {}

/** Links every selected row to the answer, all or none. */
export function coverRows(db: Db, principal: Principal, input: CoverInput): Said {
  const plan = planCover(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  if (!plan.rows.length) return { ok: false, message: "Nothing changed: the answer already covers every row selected." };
  try {
    db.transaction((tx) => {
      for (const r of plan.rows) {
        const said = linkMatrixRow(txDb(tx), principal, { rfp_id: input.rfp_id, requirement_id: r.requirement_id, answered_by: plan.answer.requirement_id });
        if (!said.ok) throw new CoverRefused(said.message);
      }
    });
  } catch (e) {
    if (e instanceof CoverRefused) return { ok: false, message: e.message };
    throw e;
  }
  return { ok: true, message: `The answer covers ${count(plan.rows.length, "more row")}. Its draft reads ${plan.rows.length === 1 ? "it" : "them"}, and the compliance matrix names it for ${plan.rows.length === 1 ? "it" : "each"}.` };
}

/** The standing links from the selected rows to the answer. */
export function standingCovers(db: Db, input: CoverInput) {
  const ids = [...new Set(input.requirement_ids)];
  if (!ids.length) return [];
  return db
    .select()
    .from(requirement_links)
    .where(and(eq(requirement_links.rfp_id, input.rfp_id), eq(requirement_links.answered_by_requirement_id, input.answer_id), inArray(requirement_links.requirement_id, ids), isNull(requirement_links.removed_at)))
    .all();
}

/** Takes the selected rows off the answer; each link stays in its row's history. */
export function uncoverRows(db: Db, principal: Principal, input: CoverInput): Said {
  if (input.requirement_ids.length > COVER_MOST) return { ok: false, message: `Select at most ${COVER_MOST} rows at a time.` };
  const links = standingCovers(db, input);
  if (!links.length) return { ok: false, message: "Nothing changed: the answer covers none of the rows selected." };
  db.transaction((tx) => {
    for (const l of links) unlinkMatrixRow(txDb(tx), principal, { rfp_id: input.rfp_id, link_id: l.link_id });
  });
  return { ok: true, message: `The answer no longer covers ${count(links.length, "row")}.` };
}
