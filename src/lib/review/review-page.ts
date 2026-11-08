import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { rfpLob } from "@/lib/people/directory";
import { labelFixer } from "@/lib/rfp/source-label";
import { reviewerPacket, reviewersWithPackets } from "./packets";
import { reviewRequestsFor } from "./review-links";
import { ownedDomains, routeToOwner } from "./sme";
import { smeView } from "./sme-view";
import { untouchedAi } from "@/lib/draft/authorship";
import { rowNamesFor } from "@/lib/extract/row-name-db";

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

  const fix = labelFixer(db, rfp_id);
  // Both tabs carry the same Ask an expert menu, so both read what its sheet offers.
  const { reqs, domains, askTo } = askSheet(db, rfp_id, fix);
  if (!packets) {
    const rows = smeView(db, rfp_id);
    const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
    return { packets: false as const, rows, reqs, domains, askTo, roster };
  }

  const reviewers = reviewersWithPackets(db, rfp_id);
  const personId = query.person ?? reviewers[0]?.person_id;
  const packet = personId ? reviewerPacket(db, rfp_id, personId) : null;
  const answerLabels = new Map(
    db
      .select({ id: response_items.response_item_id, label: requirements.source_label })
      .from(response_items)
      .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
      .where(eq(response_items.rfp_id, rfp_id))
      .all()
      .map((r) => [r.id, fix(r.label) ?? "Answer"] as const),
  );
  const linkRows = reviewRequestsFor(db, rfp_id).map((r) => ({ ...r, answerLabel: r.target_type === "sme_question" ? "Question" : (answerLabels.get(r.target_id) ?? "Library entry") }));
  // Answers whose current words are still the drafter's, for the line beside each one.
  const untouched = packet ? untouchedAi(db, rfp_id) : new Set<string>();
  return { packets: true as const, fix, reviewers, personId, packet, linkRows, untouched, reqs, domains, askTo };
}

/** The Ask an expert sheet's choices: the RFP's requirements, and who each subject area goes to (the same sheet as Answers). */
function askSheet(db: Db, rfp_id: string, fix: ReturnType<typeof labelFixer>) {
  const named = rowNamesFor(db, rfp_id);
  const reqs = db
    .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .map((r) => ({ id: r.id, label: `${named.get(r.id) ?? fix(r.label) ?? `Requirement ${r.ordinal + 1}`}: ${r.text.slice(0, 70)}${r.text.length > 70 ? "…" : ""}` }));
  const domains = ownedDomains(db);
  const lob = rfpLob(db, rfp_id);
  const askTo: Record<string, string> = {};
  for (const d of domains) {
    const to = routeToOwner(db, d, { lob });
    if (to.person_id) askTo[d] = to.name;
  }
  return { reqs, domains, askTo };
}
