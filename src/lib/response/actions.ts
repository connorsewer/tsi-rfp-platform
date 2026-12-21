import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { rowNamer } from "@/lib/extract/row-name";
import { count } from "@/lib/format/count";
import { clipAtWord } from "@/lib/text/clip";
import { COVER_MOST, coverRows, planCover, standingCovers, uncoverRows, type CoverInput } from "./cover";

/**
 * D-567. Which RFP rows an answer covers, many rows in one act. Covering is a compliance matrix link
 * per row (D-298), a person's word on what the buyer's matrix names, so Ask offers it on a card the
 * person presses, as it does a single link; taking rows off is a do act Undo this turn reverses.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  answer_id: z.string().min(1).describe("The answer's id: a question, often one whose words are left out of the response, from the RFP's Requirements page."),
  requirement_ids: z
    .array(z.string().min(1))
    .min(1)
    .max(COVER_MOST)
    .describe("The RFP rows the answer covers: questions or instructions, from the RFP's Requirements page. Its draft reads them, and the compliance matrix names the answer for each."),
});

const pages = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, `/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}/drafting/matrix`];

function coverPreview(db: Db, i: CoverInput): Preview {
  const named = rowNamer(db, i.rfp_id);
  const plan = planCover(db, i);
  if (typeof plan === "string") return refuse("invalid_input", plan);
  if (!plan.rows.length) return refuse("invalid_input", "Nothing changed: the answer already covers every row selected.");
  return {
    says: `${quoted(clipAtWord(plan.answer.requirement_text, 60))} covers ${count(plan.rows.length, "more row")}: its draft reads them, and the compliance matrix names it for each`,
    shows: { answer: named(plan.answer), rows: plan.rows.map(named), already: plan.already },
    versions: { [`requirement_links:${plan.answer.requirement_id}`]: digest(standingCovers(db, { ...i, requirement_ids: plan.rows.map((r) => r.requirement_id) }).map((l) => l.link_id)) },
  };
}

function uncoverPreview(db: Db, i: CoverInput): Preview {
  const links = standingCovers(db, i);
  if (!links.length) return refuse("invalid_input", "Nothing changed: the answer covers none of the rows selected.");
  return {
    says: `The answer no longer covers ${count(links.length, "row")}; each link stays in its row's history`,
    shows: { rows: links.length },
    versions: Object.fromEntries(links.map((l) => [`requirement_links:${l.link_id}`, digest(l.removed_at)])),
  };
}

export const RESPONSE_ACTIONS = {
  answer_cover: defineAction({
    name: "answer_cover",
    title: "Say which RFP rows an answer covers",
    describe:
      "Says which RFP rows one answer covers, so its draft reads them and the compliance matrix names it for each, with no row changed.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "answer_uncover" },
    input,
    person: [],
    preview: (i, { db }) => coverPreview(db, i),
    refresh: pages,
    run: (i, { db, principal }): Said => coverRows(db, principal, i),
  }),

  answer_uncover: defineAction({
    name: "answer_uncover",
    title: "Take RFP rows off an answer",
    describe: "Takes RFP rows off the answer that covers them; its draft stops reading them, and each link stays in its row's history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input,
    preview: (i, { db }) => uncoverPreview(db, i),
    refresh: pages,
    run: (i, { db, principal }): Said => uncoverRows(db, principal, i),
  }),
};
