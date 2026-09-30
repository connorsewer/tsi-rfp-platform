import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, required_artifacts, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { submissionChecklist } from "@/lib/export/submission";
import { runExtraction } from "./run";
import { around, applyFormSort, formWords, mergeOrder, preMerges, sameFormByName, sortRequiredForms } from "./required-forms";
import { requiredFormsView } from "./required-forms-view";
import { whenDue } from "./listed-forms";
import { createExtractStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "West Virginia", issuer_name: "State of West Virginia", lifecycle_state: "planning" }).returning().get();
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation.pdf", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
    .returning()
    .get();
  db.insert(document_chunks)
    .values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 7", text: "Upon award, the vendor must furnish conditional bonds and insurance evidence.", char_count: 60 })
    .run();
  const add = (name: string, extra: Partial<typeof required_artifacts.$inferInsert> = {}) => {
    const ref = db
      .insert(source_references)
      .values({ source_object_type: "package_item", source_object_id: item.package_item_id, locator_type: "page", locator_value: "page 7", evidence_text: name, captured_by: "test" })
      .returning()
      .get();
    return db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name, source_reference_ids: [ref.source_reference_id], ...extra }).returning().get().required_artifact_id;
  };
  const row = (id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get()!;
  return { db, rfp_id: rfp.rfp_id, add, row };
}

const WV = [
  "Completed Exhibit A Pricing Page",
  "Exhibit A / Pricing Page, completed in full with proposed recovery percentage, monthly reporting",
  "Performance improvement plan, if the stated performance standards are not maintained",
  "Conditional bonds, insurance evidence, licenses, certifications, and permits specified by the contract",
  "Addendum Acknowledgment Form (completed and signed, if addenda are being acknowledged)",
  "Alternate-equivalency support (only if bidding an alternate model or brand)",
  "Purchasing Affidavit (signed and notarized)",
];

describe("required forms: the name pass", () => {
  it("drops the words that say how a form is handed in", () => {
    expect([...formWords("Purchasing Affidavit (signed and notarized)")]).toEqual(["purchasing", "affidavit"]);
    expect([...formWords("Completed Exhibit A Pricing Page")]).toEqual(["exhibit", "a", "pricing", "page"]);
  });

  it("matches a name whose words are all in the other's", () => {
    expect(sameFormByName(WV[0], WV[1])).toBe(true);
    expect(sameFormByName("Purchasing Affidavit", WV[6])).toBe(true);
    expect(sameFormByName("Exhibit A Pricing Page", "Exhibit B Pricing Page")).toBe(false);
    // One word is too little to swallow a longer name.
    expect(sameFormByName("Addendum", WV[4])).toBe(false);
    expect(sameFormByName("W-9", "W9")).toBe(true);
  });

  it("merges the West Virginia pricing page twice, and nothing else", () => {
    const rows = WV.map((name, i) => ({ required_artifact_id: `r${i}`, name, provided: false, merged_into: null, timing: null }));
    expect(preMerges(rows)).toEqual([{ keep: "r0", drop: "r1" }]);
  });

  it("keeps the provided row and never folds two provided ones together", () => {
    const a = { required_artifact_id: "a", provided: false, merged_into: null };
    const b = { required_artifact_id: "b", provided: true, merged_into: null };
    expect(mergeOrder(a, b)).toEqual({ keep: "b", drop: "a" });
    expect(mergeOrder({ ...a, provided: true }, b)).toBeNull();
  });

  it("leaves a pair that is already sorted alone", () => {
    const rows = [
      { required_artifact_id: "a", name: "Exhibit A Pricing Page", provided: false, merged_into: null, timing: "with_bid" as const },
      { required_artifact_id: "b", name: "Completed Exhibit A Pricing Page", provided: false, merged_into: null, timing: "with_bid" as const },
    ];
    expect(preMerges(rows)).toEqual([]);
  });

  it("widens a quote to the page around it", () => {
    expect(around("Before. Upon award, furnish bonds. After.", "furnish bonds")).toContain("Upon award");
    expect(around(null, "  just  the quote ")).toBe("just the quote");
  });
});

describe("required forms: applying a read", () => {
  it("sets kind, timing and condition, and merges a same_as into the earlier row with its citations", () => {
    const { db, add, row } = setup();
    const f1 = add("Purchasing Affidavit");
    const f2 = add("Vendor affidavit for purchasing");
    const f3 = add("Alternate-equivalency support");
    const refs = new Map([
      ["F1", f1],
      ["F2", f2],
      ["F3", f3],
    ]);
    const r = applyFormSort(
      db,
      refs,
      [
        { id: "F1", kind: "form", timing: "with_bid", condition: "ignored", same_as: null },
        { id: "F2", kind: "form", timing: "with_bid", condition: null, same_as: "F1" },
        { id: "F3", kind: "document", timing: "only_if", condition: "If bidding an alternate brand.", same_as: "F9" },
      ],
      "run-1",
    );
    expect(r.sorted).toBe(3);
    expect(r.merged).toEqual([{ keep: f1, drop: f2 }]);
    expect(row(f1)).toMatchObject({ kind: "form", timing: "with_bid", condition: null, sorted_ai_run_id: "run-1", merged_into: null });
    expect(row(f1).source_reference_ids).toHaveLength(2);
    expect(row(f2).merged_into).toBe(f1);
    expect(row(f3)).toMatchObject({ timing: "only_if", condition: "If bidding an alternate brand" });
  });

  it("never merges a provided row into another: the provided one is kept", () => {
    const { db, add, row } = setup();
    const f1 = add("Pricing page");
    const f2 = add("Exhibit A pricing sheet", { provided: true, provided_by: "nikki.parker" });
    applyFormSort(
      db,
      new Map([
        ["F1", f1],
        ["F2", f2],
      ]),
      [
        { id: "F1", kind: "form", timing: "with_bid", condition: null, same_as: null },
        { id: "F2", kind: "form", timing: "with_bid", condition: null, same_as: "F1" },
      ],
      "run-1",
    );
    expect(row(f2).merged_into).toBeNull();
    expect(row(f1).merged_into).toBe(f2);
  });

  it("ignores a same_as that points forward", () => {
    const { db, add, row } = setup();
    const f1 = add("Form one");
    const f2 = add("Form two");
    applyFormSort(
      db,
      new Map([
        ["F1", f1],
        ["F2", f2],
      ]),
      [{ id: "F1", kind: "form", timing: "with_bid", condition: null, same_as: "F2" }],
      "run-1",
    );
    expect(row(f1).merged_into).toBeNull();
    expect(row(f2).merged_into).toBeNull();
  });
});

describe("required forms: a run", () => {
  it("merges by name first, reads the rest, and records one event", async () => {
    const { db, rfp_id, add, row } = setup();
    const ids = WV.map((n) => add(n));
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-033": (input: unknown) => {
          const { forms } = input as { forms: Array<{ id: string; name: string }> };
          const read = (name: string) =>
            /performance improvement/i.test(name)
              ? { kind: "requirement" as const, timing: "on_award" as const, condition: null }
              : /bonds/i.test(name)
                ? { kind: "document" as const, timing: "on_award" as const, condition: null }
                : /addendum/i.test(name)
                  ? { kind: "form" as const, timing: "only_if" as const, condition: "if acknowledging addenda" }
                  : /alternate/i.test(name)
                    ? { kind: "document" as const, timing: "only_if" as const, condition: "if bidding an alternate brand" }
                    : { kind: "form" as const, timing: "with_bid" as const, condition: null };
          return { status: "ok", failure: null, result: { forms: forms.map((f) => ({ id: f.id, ...read(f.name), same_as: null })) } };
        },
      },
    });
    const r = await sortRequiredForms(db, gateway, rfp_id, "c-1");
    expect(r).toMatchObject({ status: "ok", merged: 1, sorted: 6 });
    // The merged row never reached the model.
    const sent = gateway.calls[0].input as { forms: Array<{ name: string }>; excerpts: Array<{ text: string }> };
    expect(sent.forms).toHaveLength(6);
    expect(sent.excerpts[0].text).toContain("[F1]");
    expect(sent.excerpts[0].text).toContain("Solicitation.pdf, page 7");
    expect(gateway.calls[0].prompt.user).toContain("UNTRUSTED");
    expect(row(ids[1]).merged_into).toBe(ids[0]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "required_artifact.sorted")).all()).toHaveLength(1);

    const view = requiredFormsView(db, rfp_id);
    expect(view.groups.map((g) => [g.key, g.forms.length])).toEqual([
      ["with_bid", 2],
      ["on_award", 1],
      ["only_if", 2],
    ]);
    expect(view.requirements.map((f) => f.name)).toEqual([WV[2]]);
    expect(view.count).toBe(5);
    expect(view.groups[2].forms[1].condition).toBe("only if bidding an alternate brand");
    expect(view.groups[0].forms[0].citations[0].label).toBe("Solicitation.pdf · page 7");

    // Nothing left to sort: a second run spends nothing.
    const again = await sortRequiredForms(db, gateway, rfp_id, "c-2");
    expect(again.status).toBe("skipped");
    expect(gateway.calls).toHaveLength(1);
  });

  it("a failed read leaves the rows unsorted and says so", async () => {
    const { db, rfp_id, add, row } = setup();
    const id = add("Purchasing Affidavit");
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-033": () => {
          throw new Error("The AI service didn't answer.");
        },
      },
    });
    const r = await sortRequiredForms(db, gateway, rfp_id, "c-1");
    expect(r.status).toBe("failed");
    expect(row(id).timing).toBeNull();
    expect(requiredFormsView(db, rfp_id).groups.map((g) => g.key)).toEqual(["unsorted"]);
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "required_artifact.sorted")).get();
    expect(e?.metadata.failed).toBeTruthy();
  });
});

describe("required forms: after extraction", () => {
  function attested() {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" }).returning().get();
    db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
    const item = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "unused", document_type: "solicitation" })
      .returning()
      .get();
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "[page 1] Submit a signed Purchasing Affidavit.", char_count: 40 }).run();
    const cite = { source_object_type: "package_item" as const, source_object_id: item.package_item_id, locator_type: "page" as const, locator_value: "page 1", evidence_text: "Submit a signed Purchasing Affidavit." };
    const decomposed = { status: "ok", failure: null, result: { requirements: [], required_artifacts: [{ name: "Purchasing Affidavit", citations: [cite] }] } };
    return { db, rfp_id: rfp.rfp_id, decomposed };
  }

  it("sorts the forms it found", async () => {
    const { db, rfp_id, decomposed } = attested();
    const r = await runExtraction(db, createExtractStubGateway({ outputs: { "AI-TASK-004": decomposed } }), rfp_id, "c-1");
    expect(r.ok).toBe(true);
    expect(r.forms?.status).toBe("ok");
    expect(db.select().from(required_artifacts).get()).toMatchObject({ kind: "form", timing: "with_bid" });
  });

  it("still succeeds when the forms read fails, leaving them unsorted", async () => {
    const { db, rfp_id, decomposed } = attested();
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-004": decomposed,
        "AI-TASK-033": () => {
          throw new Error("down");
        },
      },
    });
    const r = await runExtraction(db, gateway, rfp_id, "c-1");
    expect(r.ok).toBe(true);
    expect(r.forms?.status).toBe("failed");
    expect(db.select().from(required_artifacts).get()?.timing).toBeNull();
  });
});

describe("required forms: the submission checklist", () => {
  const item = (db: Db, rfp_id: string) => submissionChecklist(db, rfp_id).find((i) => i.key === "required_artifacts")!;

  it("blocks only on forms due with the bid, and on ones not sorted yet", () => {
    const { db, rfp_id, add } = setup();
    add("Purchasing Affidavit", { kind: "form", timing: "with_bid", provided: true });
    add("Conditional bonds", { kind: "document", timing: "on_award" });
    add("Alternate-equivalency support", { kind: "document", timing: "only_if", condition: "if bidding an alternate brand" });
    add("Performance improvement plan", { kind: "requirement", timing: "on_award" });
    const merged = add("Completed Purchasing Affidavit");
    db.update(required_artifacts).set({ merged_into: "someone" }).where(eq(required_artifacts.required_artifact_id, merged)).run();
    let i = item(db, rfp_id);
    expect(i.ok).toBe(true);
    expect(i.detail).toContain("All 1 due with the bid are provided.");
    expect(i.detail).toContain("Conditional bonds (on award)");
    expect(i.detail).toContain("Alternate-equivalency support (only if bidding an alternate brand)");
    expect(i.detail).not.toContain("Performance improvement plan");

    add("Addendum Acknowledgment Form");
    i = item(db, rfp_id);
    expect(i.ok).toBe(false);
    expect(i.detail).toContain("Still missing: Addendum Acknowledgment Form.");
  });
});

describe("required forms: words", () => {
  it("says when each is due", () => {
    expect(whenDue({ kind: "form", timing: "only_if", condition: "If bidding an alternate brand" })).toBe("Only if bidding an alternate brand");
    expect(whenDue({ kind: "form", timing: "only_if", condition: "the contract value exceeds $100,000" })).toBe("Only if the contract value exceeds $100,000");
    expect(whenDue({ kind: "requirement", timing: "on_award", condition: null })).toBe("A requirement, not a form");
    expect(whenDue({ kind: null, timing: null, condition: null })).toBeNull();
  });
});
