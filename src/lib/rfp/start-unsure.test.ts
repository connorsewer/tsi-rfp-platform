import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { package_items, people, requirement_reads, requirements, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { changeRequirementKinds } from "@/lib/extract/edit";
import { listStates } from "@/lib/extract/list-confirm";
import { unsureOf } from "@/lib/extract/read-scope";
import { unmarkKinds } from "@/lib/extract/requirement-undo";
import type { Principal } from "@/lib/actions/principal";
import { cardOf, cardTitle, pressWords, startUnsure } from "./start-unsure";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Tolls", issuer_name: "An authority", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = db
    .insert(package_items)
    .values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "unused/RFP.pdf", document_type: "solicitation", version_status: "current", requirements_source: true })
    .returning()
    .get().package_item_id;
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 0, accounted: 0, unaccounted_ids: [], furniture_ids: [], by_kind: {}, disagreements: 0, complete: true }).run();
  let ordinal = 0;
  const row = (kind: "question" | "boilerplate", text: string, second_read_kind: "instruction" | "heading" | null, label: string | null = null) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: "1", captured_by: "extract" }).returning().get().source_reference_id;
    return db.insert(requirements).values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind, mandatory_level: "mandatory", source_label: label, source_reference_ids: [ref], second_read_kind }).returning().get().requirement_id;
  };
  return { db, rfp_id, row };
}

describe("startUnsure: Start's cards, one per guess (upload-to-draft P2)", () => {
  it("merges the reasons that guess the same kind into one card, lists the asking rows first, and adds up to the unsure count", () => {
    const { db, rfp_id, row } = setup();
    const a = row("question", "Proposals must be delivered by 2 PM.", "instruction");
    const b = row("question", "Describe your call center hours.", "instruction", "3.4.2");
    const c = row("question", "Scope of Services", "heading");
    const d = row("boilerplate", "The Contractor must keep records for 3 years.", "instruction");
    const u = startUnsure(db, rfp_id);
    // Split rows guessed "not a question" share one card that marks boilerplate; a duty in the words stays an instruction.
    expect(u.cards.map((x) => [x.key, x.kind, x.rowIds])).toEqual([
      ["not_question", "boilerplate", [a, b]],
      ["heading", "heading", [c]],
      ["duty", "instruction", [d]],
    ]);
    expect(u.cards[0].lessSure).toEqual([{ id: b, label: "3.4.2", text: "Describe your call center hours." }]);
    expect(u.cards[0].press).toBe("Mark 2 as boilerplate (the 1 below included)");
    expect(u.cards[1].press).toBe("Mark it as a heading");
    // The reads carry no heading level, so a heading group press marks level 1 (the page sends it); Undo and Mark as change it.
    expect(u.cards[2].press).toBe("Mark it as an instruction");
    expect(u.total).toBe(listStates(db, rfp_id).reduce((n, s) => n + unsureOf(s), 0));
    expect(u.guessed).toBe(4);
  });

  it("words each card in plain English", () => {
    expect(cardTitle("not_question", 191)).toBe("Signet thinks these 191 are not questions");
    expect(cardTitle("duty", 11)).toBe("Signet thinks these 11 are duties for TSI, not questions");
    expect(cardTitle("question", 11)).toBe("Signet thinks these 11 are questions");
    expect(cardTitle("heading", 1)).toBe("Signet thinks this row is a heading, not a question");
    expect(pressWords("not_question", 191, 11)).toBe("Mark 191 as boilerplate (the 11 below included)");
    expect(pressWords("duty", 2, 2)).toBe("Mark 2 as instructions");
    expect(pressWords("question", 11, 3)).toBe("Mark 11 as questions");
  });

  it("puts each group on its card by guess and reason", () => {
    expect(cardOf({ guess: "instruction", reason: "reads_differ" })).toBe("not_question");
    expect(cardOf({ guess: "boilerplate", reason: "reads_differ" })).toBe("not_question");
    expect(cardOf({ guess: "instruction", reason: "duty_words" })).toBe("duty");
    expect(cardOf({ guess: "heading", reason: "reads_differ" })).toBe("heading");
    expect(cardOf({ guess: null, reason: "scanned_words" })).toBe("scan");
  });
});

describe("unmarkKinds: a group press taken back", () => {
  it("puts every row back as it was, unsure again, in one Undo", () => {
    const { db, rfp_id, row } = setup();
    const person = db.insert(people).values({ name: "Joana", email: "joana@example.test" }).returning().get();
    const ids = [row("question", "Proposals must be delivered by 2 PM.", "instruction"), row("question", "Bids are opened in public.", "instruction")];
    const marked = changeRequirementKinds(db, { rfp_id, requirement_ids: ids, kind: "instruction", actor_id: person.person_id });
    expect(marked.ok).toBe(true);
    expect(startUnsure(db, rfp_id).total).toBe(0);
    const principal: Principal = { person_id: person.person_id, actor_id: person.person_id, role: "writer", via: "button", correlation_id: "press" };
    const back = unmarkKinds(db, principal, { rfp_id, batch: marked.batch! });
    expect(back).toEqual({ ok: true, message: "Put 2 rows back as they were." });
    for (const id of ids) expect(db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()).toMatchObject({ kind: "question", second_read_kind: "instruction" });
    expect(startUnsure(db, rfp_id).total).toBe(2);
    expect(unmarkKinds(db, principal, { rfp_id, batch: marked.batch! }).ok).toBe(false);
  });
});
