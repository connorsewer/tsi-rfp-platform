import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { setRestricted } from "@/lib/library/restricted";
import { askBuyer } from "@/lib/rfp/buyer-questions";
import { splitLastSentence } from "./citations";
import { answerNotes, notesContext } from "./answer-notes";
import { documentOf } from "./document";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, rfp_lead_id: NIKKI }).returning().get();
  const q = db
    .insert(S.requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Name two client references.", normalized_requirement: "Name two client references.", category: "other", kind: "question", source_label: "2.1" })
    .returning()
    .get();
  const ref = db.insert(S.content_items).values({ content_type: "atomic_answer", content_text_or_reference: "Acme Insurance, contact Jane Roe.", origin: "responsive_export", title: "Acme reference", content_hash: "a" }).returning().get();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "Acme Insurance is a client.", status: "drafted", source_content_item_ids: [ref.content_item_id] }).run();
  return { db, rfp_id: rfp.rfp_id, q, ref };
}

describe("answer notes", () => {
  it("gives Answers and the Document's margin the same notes about a question", () => {
    const { db, rfp_id, q, ref } = setup();
    expect(askBuyer(db, { rfp_id, requirement_id: q.requirement_id, text: "May references be named?", actor_id: NIKKI }).ok).toBe(true);
    expect(setRestricted(db, { content_item_id: ref.content_item_id, restricted: true, reasons: ["client_contacts"], actor_id: NIKKI }).ok).toBe(true);

    const item = db.select().from(S.response_items).get()!;
    const notes = answerNotes(db, notesContext(db, rfp_id, new Map([[q.requirement_id, "2.1"]])), { requirement_id: q.requirement_id, item });
    expect(notes.map((n) => [n.type, n.kind, n.urgent])).toEqual([
      ["buyer", "a question for the buyer, not sent yet", false],
      ["restricted", "cites a restricted entry", true],
    ]);
    expect(notes[0]).toMatchObject({ text: "“May references be named?”", href: `/rfps/${rfp_id}/qa` });
    expect(notes[1].href).toBe(`/content/${ref.content_item_id}`);

    const answer = documentOf(db, rfp_id, [NIKKI]).sections[0].blocks[0];
    expect(answer.kind === "answer" && answer.about.map((n) => n.key)).toEqual(notes.map((n) => n.key));
  });

  it("pairs a citation with the sentence right before it", () => {
    expect(splitLastSentence("TSI has served carriers since 1970. It recovers 31% of placements.")).toEqual(["TSI has served carriers since 1970. ", "It recovers 31% of placements."]);
    expect(splitLastSentence("One sentence only. ")).toEqual(["", "One sentence only. "]);
    expect(splitLastSentence("He said “yes.” Then left")).toEqual(["He said “yes.” ", "Then left"]);
  });
});
