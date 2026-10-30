import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, document_chunks, package_items, portal_checklists, required_artifacts, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { submissionChecklist } from "@/lib/export/submission";
import { runExtraction } from "./run";
import { around, applyFormSort, formWords, mergeOrder, preMerges, sameFormByName, sameWords, setFormKind, sortRequiredForms, staleForms, versionBefore } from "./required-forms";
import { requiredFormsView } from "./required-forms-view";
import { whenDue } from "./listed-forms";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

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
    // D-167: forms to complete, then exhibits, each grouped by when it is due.
    expect(view.lists.map((l) => [l.key, l.groups.map((g) => [g.key, g.forms.length])])).toEqual([
      [
        "form",
        [
          ["with_bid", 2],
          ["only_if", 1],
        ],
      ],
      [
        "document",
        [
          ["on_award", 1],
          ["only_if", 1],
        ],
      ],
    ]);
    expect(view.lists.map((l) => l.title)).toEqual(["Forms", "Exhibits"]);
    expect(view.requirements.map((f) => f.name)).toEqual([WV[2]]);
    expect(view.count).toBe(5);
    expect(view.stale).toBe(0);
    expect(view.lists[1].groups[1].forms[0].condition).toBe("only if bidding an alternate brand");
    expect(view.lists[0].groups[0].forms[0].citations[0].label).toBe("Solicitation.pdf · page 7");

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
          throw new Error("The AI service did not answer.");
        },
      },
    });
    const r = await sortRequiredForms(db, gateway, rfp_id, "c-1");
    expect(r.status).toBe("failed");
    expect(row(id).timing).toBeNull();
    const view = requiredFormsView(db, rfp_id);
    expect(view.lists).toEqual([]);
    expect(view.unsortedForms.map((f) => f.id)).toEqual([id]);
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
    const decomposed = classified([passageClass("P1", { kind: "instruction" })], [{ name: "Purchasing Affidavit", passages: ["P1"] }]);
    return { db, rfp_id: rfp.rfp_id, decomposed };
  }

  it("sorts the forms it found", async () => {
    const { db, rfp_id, decomposed } = attested();
    const r = await runExtraction(db, createExtractStubGateway({ outputs: { "AI-TASK-036": decomposed } }), rfp_id, "c-1");
    expect(r.ok).toBe(true);
    expect(r.forms?.status).toBe("ok");
    expect(db.select().from(required_artifacts).get()).toMatchObject({ kind: "form", timing: "with_bid" });
  });

  it("still succeeds when the forms read fails, leaving them unsorted", async () => {
    const { db, rfp_id, decomposed } = attested();
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": decomposed,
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
    expect(whenDue({ kind: "form", timing: "only_if", condition: "If bidding an alternate brand" })).toBe("Form · Only if bidding an alternate brand");
    expect(whenDue({ kind: "document", timing: "only_if", condition: "the contract value exceeds $100,000" })).toBe("Exhibit · Only if the contract value exceeds $100,000");
    expect(whenDue({ kind: "document", timing: "with_bid", condition: null })).toBe("Exhibit · With the bid");
    expect(whenDue({ kind: "requirement", timing: "on_award", condition: null })).toBe("A requirement, not a form");
    expect(whenDue({ kind: null, timing: null, condition: null })).toBeNull();
  });
});

describe("required forms: forms and exhibits (D-167)", () => {
  const oldRun = (db: Db, rfp_id: string) =>
    db
      .insert(ai_runs)
      .values({ rfp_id, correlation_id: "old", task_id: "AI-TASK-033", task_version: "1.0.0", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1.0.0", status: "ok" })
      .returning()
      .get().ai_run_id;

  it("reads again the rows a read sorted under older rules, whole, and leaves a person's alone", async () => {
    const { db, rfp_id, add, row } = setup();
    const run = oldRun(db, rfp_id);
    const oig = add("Proof of formal corporate compliance program aligned with OIG guidelines", { kind: "form", timing: "with_bid", sorted_ai_run_id: run });
    const pricing = add("Completed Exhibit A Pricing Page", { kind: "form", timing: "with_bid", sorted_ai_run_id: run });
    const plan = add("Performance improvement plan", { kind: "requirement", timing: "on_award", sorted_ai_run_id: run });
    const moved = add("Coder credentials (AHIMA/AAPC)", { kind: "form", timing: "with_bid", sorted_ai_run_id: null });
    const certificate = add("Certificate of insurance", { kind: "document", timing: "with_bid", sorted_ai_run_id: run, provided: true });
    expect(staleForms(db, rfp_id).map((a) => a.required_artifact_id)).toEqual([oig, pricing, plan, certificate]);
    expect(requiredFormsView(db, rfp_id).stale).toBe(4);

    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-033": (input: unknown) => {
          const { forms } = input as { forms: Array<{ id: string; name: string }> };
          return {
            status: "ok",
            failure: null,
            result: {
              forms: forms.map((f) => ({
                id: f.id,
                kind: /pricing/i.test(f.name) ? ("form" as const) : /improvement|insurance/i.test(f.name) ? ("requirement" as const) : ("document" as const),
                timing: /pricing/i.test(f.name) ? ("with_bid" as const) : ("on_award" as const),
                condition: null,
                same_as: null,
              })),
            },
          };
        },
      },
    });
    const r = await sortRequiredForms(db, gateway, rfp_id, "c-1");
    expect(r).toMatchObject({ status: "ok", sorted: 0, moved: 2 });
    expect(r.message).toBe("2 changed on a second read.");
    // Kind and timing both come from the new read.
    expect(row(oig)).toMatchObject({ kind: "document", timing: "on_award", sorted_ai_run_id: r.ai_run_id });
    expect(row(pricing)).toMatchObject({ kind: "form", timing: "with_bid", sorted_ai_run_id: r.ai_run_id });
    expect(row(plan)).toMatchObject({ kind: "requirement", timing: "on_award", sorted_ai_run_id: r.ai_run_id });
    // A provided row stays a file; its timing still moves.
    expect(row(certificate)).toMatchObject({ kind: "document", timing: "on_award" });
    // A row a person placed is shown, so a repeat can point at it, but never changed.
    expect(row(moved)).toMatchObject({ kind: "form", timing: "with_bid", sorted_ai_run_id: null });
    expect(staleForms(db, rfp_id)).toEqual([]);

    // Nothing left to read again.
    expect((await sortRequiredForms(db, gateway, rfp_id, "c-2")).status).toBe("skipped");
    expect(gateway.calls).toHaveLength(1);
  });

  it("lets a person move one, and no later read moves it back", async () => {
    const { db, rfp_id, add, row } = setup();
    const run = oldRun(db, rfp_id);
    const id = add("Formal breach response plan", { kind: "form", timing: "with_bid", sorted_ai_run_id: run });
    const req = add("Performance improvement plan", { kind: "requirement", timing: "on_award" });
    expect(setFormKind(db, { rfp_id, required_artifact_id: id, kind: "document", actor_id: "nikki.parker" })).toEqual({ ok: true, message: "Formal breach response plan moved to Exhibits." });
    expect(row(id)).toMatchObject({ kind: "document", timing: "with_bid", sorted_ai_run_id: null });
    expect(staleForms(db, rfp_id)).toEqual([]);
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "required_artifact.kind_changed")).get();
    expect(e).toMatchObject({ actor_id: "nikki.parker", previous_state: "form", new_state: "document", related_object_id: id });

    // A requirement can become an exhibit and then shows in the list.
    setFormKind(db, { rfp_id, required_artifact_id: req, kind: "document", actor_id: "nikki.parker" });
    const view = requiredFormsView(db, rfp_id);
    expect(view.requirements).toEqual([]);
    expect(view.lists.map((l) => l.key)).toEqual(["document"]);
    expect(view.lists[0].count).toBe(2);

    expect(setFormKind(db, { rfp_id, required_artifact_id: id, kind: "document", actor_id: "x" }).message).toContain("already under Exhibits");
    expect(setFormKind(db, { rfp_id: "other", required_artifact_id: id, kind: "form", actor_id: "x" }).ok).toBe(false);
    expect(setFormKind(db, { rfp_id, required_artifact_id: id, kind: "form", actor_id: "" }).ok).toBe(false);
  });

  it("merges two rows a read sorted when their names have the same words, never a person's (D-246)", () => {
    const sorted = (id: string, name: string, sorted_ai_run_id: string | null = "run") => ({ required_artifact_id: id, name, provided: false, merged_into: null, timing: "with_bid" as const, sorted_ai_run_id });
    expect(sameWords("Acknowledgment Of Contract Terms form", "Acknowledgment Of Contract Terms")).toBe(true);
    expect(sameWords("Exhibit A Pricing Page", "Exhibit A Pricing Page, monthly reporting")).toBe(false);
    expect(preMerges([sorted("a", "Acknowledgment Of Contract Terms form"), sorted("b", "Acknowledgment Of Contract Terms")])).toEqual([{ keep: "a", drop: "b" }]);
    // A longer name is a read's call, as before.
    expect(preMerges([sorted("a", "Exhibit A Pricing Page"), sorted("b", "Exhibit A Pricing Page, monthly reporting")])).toEqual([]);
    // One a person separated or edited keeps its own row.
    expect(preMerges([sorted("a", "Acknowledgment Of Contract Terms form"), sorted("b", "Acknowledgment Of Contract Terms", null)])).toEqual([]);
  });

  it("shows the read the headings over each cited place (D-246)", async () => {
    const { db, rfp_id, add } = setup();
    const item = db.select().from(package_items).get()!;
    const ref = (locator: string) =>
      db.insert(source_references).values({ source_object_type: "package_item", source_object_id: item.package_item_id, locator_type: "page", locator_value: locator, evidence_text: "x", captured_by: "test" }).returning().get().source_reference_id;
    db.insert(requirements).values([
      { rfp_id, ordinal: 0, requirement_text: "Contract Terms", normalized_requirement: "Contract Terms", category: "other", kind: "heading", heading_level: 1, source_label: "7", source_reference_ids: [ref("page 6")] },
      { rfp_id, ordinal: 1, requirement_text: "The contractor shall furnish conditional bonds and insurance evidence.", normalized_requirement: "x", category: "other", kind: "instruction", source_reference_ids: [ref("page 7")] },
    ]).run();
    add("Conditional bonds");
    let seen = "";
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-033": (input: unknown) => {
          seen = (input as { excerpts: Array<{ text: string }> }).excerpts.map((e) => e.text).join("\n");
          return { status: "ok", failure: null, result: { forms: [{ id: "F1", kind: "document" as const, timing: "on_award" as const, condition: null, same_as: null }] } };
        },
      },
    });
    await sortRequiredForms(db, gateway, rfp_id, "c-1");
    expect(seen).toContain("(Solicitation.pdf, page 7, under 7 Contract Terms)");
  });

  it("compares task versions", () => {
    expect(versionBefore("1.0.0", "1.1.0")).toBe(true);
    expect(versionBefore("1.1.0", "1.1.0")).toBe(false);
    expect(versionBefore("1.10.0", "1.9.0")).toBe(false);
  });
});
