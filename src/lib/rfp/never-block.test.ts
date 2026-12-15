import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { propose, decideProposed } from "@/lib/changes/proposed";
import { authorizeSubmission, recordOutcome, recordReceipt } from "@/lib/export/submission";
import { signOffFinalQa, startFinalQa } from "@/lib/export/final-qa";
import { attachLibraryDocument } from "@/lib/library/artifacts";
import { createContentItem } from "@/lib/library/edit";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision-record";
import { recordDebrief } from "@/lib/outcomes/outcomes";
import { approveResponse, editResponse } from "@/lib/review/states";
import { closeRfp, reopenRfp } from "@/lib/rfp/close";
import { seedPeople } from "@/test/people";
import { NEVER_BLOCK_LEFT } from "./never-block-left";

/** D-545, D-632: each act a person takes on the bid path or the Library add, with worst-case content, never refuses. NEVER_BLOCK_LEFT only goes down. */

const WRITER = "dana.reyes";
const BLOCKED = "TSI is HITRUST certified.";
const NOW = new Date("2026-11-02T15:00:00Z");

type Outcome = { ok: boolean };

function freshDb(): Db {
  const db = openDb(":memory:");
  seedPeople(db, WRITER);
  return db;
}

function worstBid() {
  const db = freshDb();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Worst case RFP", issuer_name: "Invented Transit Agency", lifecycle_state: "drafting" }).returning().get();
  const [q1, q2] = ["1.01", "1.02"].map((label, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "security", requirement_text: label, normalized_requirement: label }).returning().get(),
  );
  const claimed = db
    .insert(S.response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, response_text: `We protect data. ${BLOCKED}`, status: "drafted", governance_flags: [{ kind: "d3_certification", verdict: "blocked", claim_text: BLOCKED, detail: "Not held." }] })
    .returning()
    .get();
  const plain = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, response_text: "We use role-based access.", status: "drafted" }).returning().get();
  return { db, rfp, q1, q2, claimed, plain };
}

function libraryFile(db: Db, title: string, meta: Record<string, unknown>, trust_status: string) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "attachment", content_text_or_reference: title, content_hash: title, trust_status: trust_status as never, origin: "document_library", metadata: { entity: "TSI", superseded_by: null, ...meta } })
    .returning()
    .get();
}

function attachFile(state: "expired" | "replaced"): Outcome {
  const { db, rfp } = worstBid();
  const form = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance" }).returning().get();
  const file =
    state === "expired"
      ? libraryFile(db, "Insurance certificate, ended", { doc_type: "insurance_certificate", valid_through: "2026-09-01" }, "stale")
      : libraryFile(db, "Insurance certificate, older year", { doc_type: "insurance_certificate", year: 2025 }, "superseded");
  return attachLibraryDocument(db, { rfp_id: rfp.rfp_id, required_artifact_id: form.required_artifact_id, content_item_id: file.content_item_id, actor_id: WRITER }, NOW);
}

function libraryApproval(words: string): Outcome {
  const db = freshDb();
  const made = createContentItem(db, { title: "Data protection", body: words, domain_tags: [], actor_id: WRITER });
  if (!made.ok) return made;
  return recordTrustDecisionCore(db, { content_item_id: made.item.content_item_id, choice: "approve_trusted", actor_id: WRITER, note: "" });
}

const CASES: Record<string, () => Outcome> = {
  "write a blocked claim into an answer": () => {
    const { db, plain } = worstBid();
    return editResponse(db, { response_item_id: plain.response_item_id, response_text: `We use role-based access. ${BLOCKED}`, actor_id: WRITER });
  },
  "approve an answer that holds a blocked claim": () => {
    const { db, claimed } = worstBid();
    return approveResponse(db, { response_item_id: claimed.response_item_id, actor_id: WRITER, over_doubts: true });
  },
  "approve an answer over contradicted claims with no reason": () => {
    const { db, rfp, q2 } = worstBid();
    const red = db
      .insert(S.response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, version: 2, response_text: "We recover 90% of balances.", status: "drafted", governance_flags: [{ kind: "number_check", verdict: "red", claim_text: "90%", detail: "Facts say 31%." }] })
      .returning()
      .get();
    return approveResponse(db, { response_item_id: red.response_item_id, actor_id: WRITER, over_doubts: true });
  },
  "accept a change that adds a blocked claim": () => {
    const { db, rfp, q2 } = worstBid();
    const batch = propose(db, {
      rfp_id: rfp.rfp_id,
      source: "writer",
      actor_id: WRITER,
      proposals: [{ target_type: "response_item", target_id: q2.requirement_id, base_version: 1, base_text: "We use role-based access.", current_version: 1, proposed_text: `We use role-based access. ${BLOCKED}` }],
    });
    const change = db.select().from(S.proposed_changes).all().find((c) => c.batch_id === batch)!;
    return decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: WRITER, seen_version: 1 });
  },
  "start final QA with nothing approved and no checks": () => {
    const { db, rfp } = worstBid();
    return startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: WRITER });
  },
  "sign off final QA with no note": () => {
    const { db, rfp } = worstBid();
    return signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: WRITER, note: "" });
  },
  "authorize the send with nothing approved and no conditions": () => {
    const { db, rfp } = worstBid();
    return authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: WRITER, submission_method: "portal", conditions: [], package_version: "v1" });
  },
  "record a receipt with no authorization in Signet": () => {
    const { db, rfp } = worstBid();
    return recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: WRITER, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] });
  },
  "record an outcome with no receipt": () => {
    const { db, rfp } = worstBid();
    return recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: null, final_outcome: "lost", confirmed_by: WRITER });
  },
  "record a debrief with no outcome": () => {
    const { db, rfp } = worstBid();
    return recordDebrief(db, { rfp_id: rfp.rfp_id, what_worked: "Pricing page.", recorded_by: WRITER });
  },
  "close by hand with no note, then reopen": () => {
    const { db, rfp } = worstBid();
    const closed = closeRfp(db, { rfp_id: rfp.rfp_id, reason: "withdrawn", note: "", actor_id: WRITER });
    return closed.ok ? reopenRfp(db, { rfp_id: rfp.rfp_id, actor_id: WRITER }) : closed;
  },
  "attach an expired library file to a bid": () => attachFile("expired"),
  "attach a replaced library file to a bid": () => attachFile("replaced"),
  "add a library entry that holds a blocked claim, twice, with no owner": () => {
    const db = freshDb();
    const add = () => createContentItem(db, { title: "Data protection", body: `We protect data. ${BLOCKED}`, domain_tags: [], actor_id: WRITER });
    const first = add();
    return first.ok ? add() : first;
  },
  "approve a library entry as trusted with no note": () => libraryApproval("We use role-based access."),
  "approve a library entry over a blocked claim with no note": () => libraryApproval(`We protect data. ${BLOCKED}`),
};

describe("nothing blocks a bid or a Library add (D-545, D-632)", () => {
  it.each(Object.keys(CASES).filter((k) => !NEVER_BLOCK_LEFT.has(k)))("%s", (name) => {
    expect(CASES[name]()).toMatchObject({ ok: true });
  });

  it.each([...NEVER_BLOCK_LEFT])("still refuses, so it stays on the list: %s", (name) => {
    expect(CASES[name], "a name on the list with no case").toBeDefined();
    expect(CASES[name]().ok, "this act no longer refuses: take it off NEVER_BLOCK_LEFT").toBe(false);
  });
});
