import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, requirement_gates, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { reviewerPacket, reviewersWithPackets } from "./packets";
import { reviewRequestsFor } from "./review-links";
import { askRouting } from "./sme";
import { smeView } from "./sme-view";
import { untouchedAi } from "@/lib/draft/authorship";
import { rowNamer } from "@/lib/extract/row-name";

/** What the address asks Review for: `?view=packets`, and `?person=` for whose packet. */
export interface ReviewQuery {
  view?: string;
  person?: string;
}

/**
 * What Review › Expert questions shows, and Reviewer packets with
 * `?view=packets`: the page renders it, and Ask reads it through its view. The questions with
 * what the Ask an expert sheet needs; or the reviewers with answers waiting, one reviewer's
 * packet, and every review link on the RFP. Null when the RFP doesn't exist. Read-only.
 */
export function reviewPage(db: Db, rfp_id: string, query: ReviewQuery) {
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
  const packets = query.view === "packets";

  const named = rowNamer(db, rfp_id);
  // Both tabs carry the same Ask an expert menu, so both read what its sheet offers.
  const { reqs, domains, askTo, chosenTo } = askSheet(db, rfp_id, named);
  if (!packets) {
    const rows = smeView(db, rfp_id);
    const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
    return { packets: false as const, rows, reqs, domains, askTo, chosenTo, roster };
  }

  const reviewers = reviewersWithPackets(db, rfp_id);
  const personId = query.person ?? reviewers[0]?.person_id;
  const packet = personId ? reviewerPacket(db, rfp_id, personId) : null;
  const answerLabels = new Map(
    db
      .select({ id: response_items.response_item_id, requirement_id: response_items.requirement_id })
      .from(response_items)
      .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
      .where(eq(response_items.rfp_id, rfp_id))
      .all()
      .map((r) => [r.id, named(r.requirement_id)] as const),
  );
  const linkRows = reviewRequestsFor(db, rfp_id).map((r) => ({ ...r, answerLabel: r.target_type === "sme_question" ? "Question" : (answerLabels.get(r.target_id) ?? "Library entry") }));
  // Answers whose current words are still the drafter's, for the line beside each one.
  const untouched = packet ? untouchedAi(db, rfp_id) : new Set<string>();
  return { packets: true as const, named, reviewers, personId, packet, linkRows, untouched, reqs, domains, askTo, chosenTo };
}

/**
 * The Ask an expert sheet's choices: the RFP's rows, each marked `main` when it is a question or a gate (what an expert
 * answers or confirms), and who each subject area goes to (the same sheet as Answers). The sheet lists the main rows
 * first and every row one press away: a PECO-sized RFP has 2,382 rows and 311 questions, and a list of every row hid
 * the questions, but a person may still ask about a heading or an instruction.
 */
function askSheet(db: Db, rfp_id: string, named: ReturnType<typeof rowNamer>) {
  const gates = new Set(db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().map((g) => g.id));
  const reqs = db
    .select({ id: requirements.requirement_id, text: requirements.requirement_text, kind: requirements.kind, status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .map((r) => ({
      id: r.id,
      // A heading's name is its words, so they are not said twice.
      label: `${named(r.id)}${r.kind === "heading" ? "" : `: ${r.text.slice(0, 70)}${r.text.length > 70 ? "…" : ""}`}${r.status === REMOVED_STATUS ? " (removed)" : ""}`,
      main: r.status !== REMOVED_STATUS && (r.kind === "question" || gates.has(r.id)),
    }));
  return { reqs, ...askRouting(db, rfp_id) };
}
