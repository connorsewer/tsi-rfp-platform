import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { Principal } from "@/lib/actions/principal";
import { withoutReversed } from "@/lib/actions/reverse";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { WorkflowEventRow } from "@/lib/domain/events";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { numberCheck } from "@/lib/governance/numbers";
import { registryOverlayView } from "@/lib/governance/registry";
import { contentHash } from "@/lib/retrieve/import";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { companyValues, setCompanyValue, undoCompanyValue } from "./company-value";
import { keptFactFields } from "./details";
import { registryFacts } from "./registry-facts";
import { filterFacts, type RegistryRow } from "./registry-list";
import { undoFactValue } from "./registry-undo";
import { companyValueHasNoSource, hasNoSource, NEEDS_SOURCE } from "./source";
import { addFact, changeFactValue, factStewardship } from "./stewardship";

let n = 0;
const as = (actor_id: string): Principal => ({ person_id: actor_id, actor_id, role: "writer", via: "button", correlation_id: `t-${++n}` });

function setup() {
  const db = openDb(":memory:");
  db.insert(S.facts_registry).values({ fact_id: "headcount", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "registry", governance: "verified", as_of: "2026-01-01", note: "HR system, Jan 2026" }).run();
  const row = (id: string) => db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, id)).get()!;
  const events = (type: WorkflowEventType) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all() as WorkflowEventRow[];
  return { db, row, events };
}

/** The rows the Facts list reads, as far as the filter and the count line look at them. */
const listRows = (db: ReturnType<typeof openDb>) =>
  registryOverlayView(db).map((v) => ({ ...v, proof: { kind: v.governance.includes("verif") && !v.governance.startsWith("needs") ? "verified" : "needs_verification", label: "" }, used: [], steward: factStewardship(db).get(v.fact_id)! }) as unknown as RegistryRow);

describe("D-579 where a value comes from is a record, never a gate", () => {
  it("adds a fact with no source: it saves, needs verification, and reads No source", () => {
    const { db, row } = setup();
    const r = addFact(db, { label: "Sites", value_text: "20", where: " ", owner_id: null, actor_id: "neil.brooks" });
    expect(r).toMatchObject({ ok: true, fact_id: "app-sites" });
    expect(row("app-sites")).toMatchObject({ note: null, governance: "needs-verification" });
    expect(hasNoSource(row("app-sites"))).toBe(true);
    // With a source it is verified, and has one.
    addFact(db, { label: "Offices", value_text: "4", where: "Lease list", owner_id: null, actor_id: "neil.brooks" });
    expect(row("app-offices")).toMatchObject({ note: "Lease list", governance: "verified" });
    expect(hasNoSource(row("app-offices"))).toBe(false);

    const rows = listRows(db);
    expect(filterFacts(rows, { proof: NEEDS_SOURCE }).map((x) => x.fact_id)).toEqual(["app-sites"]);
    expect(registryFacts(rows)).toContain("1 needs a source");
  });

  it("never marks a row the KB file wrote; a KB value changed here with no source is marked, and the import keeps it so", () => {
    const { db, row } = setup();
    expect(hasNoSource(row("headcount"))).toBe(false);
    expect(hasNoSource({ source: "app", note: "  ", set_in_app: null })).toBe(true);
    const r = changeFactValue(db, { fact_id: "headcount", value_text: "11,000+", where: "", actor_id: "neil.brooks" });
    expect(r.ok).toBe(true);
    // The old note described the old value, so it goes; Undo puts it back.
    expect(row("headcount")).toMatchObject({ value_text: "11,000+", note: null });
    expect(hasNoSource(row("headcount"))).toBe(true);
    const now = row("headcount");
    const incoming = { ...now, value_text: "10,000+", value_number: 10000, as_of: "2026-01-01", note: "HR system, Jan 2026" };
    expect(keptFactFields(incoming, now)).toMatchObject({ value_text: "11,000+", note: null });

    expect(undoFactValue(db, as("neil.brooks"), { batch: r.batch! }).ok).toBe(true);
    expect(row("headcount")).toMatchObject({ value_text: "10,000+", note: "HR system, Jan 2026" });
  });

  it("adds or corrects a source on the same value: only the note changes, and Undo puts back only the note", () => {
    const { db, row, events } = setup();
    addFact(db, { label: "Sites", value_text: "20", where: "", owner_id: null, actor_id: "neil.brooks" });
    const due = factStewardship(db).get("app-sites")!.due_at;
    const asOf = row("app-sites").as_of;

    const added = changeFactValue(db, { fact_id: "app-sites", value_text: "20", where: "Facilities list", actor_id: "joana" });
    expect(added).toMatchObject({ ok: true, message: "Source added." });
    expect(row("app-sites")).toMatchObject({ value_text: "20", note: "Facilities list", as_of: asOf });
    expect(hasNoSource(row("app-sites"))).toBe(false);
    // No new check, no value event, no read of the answers.
    expect(factStewardship(db).get("app-sites")!.due_at).toBe(due);
    expect(events("fact.value_changed")).toHaveLength(0);
    expect(events("library.facts_changed")).toHaveLength(0);
    expect(events("fact.source_set").at(-1)!.metadata).toMatchObject({ changed: ["note"], before: { note: null }, after: { note: "Facilities list" } });

    expect(changeFactValue(db, { fact_id: "app-sites", value_text: "20", where: "Facilities list", actor_id: "joana" })).toMatchObject({ ok: false, message: "Change the value or the source to save." });
    expect(changeFactValue(db, { fact_id: "app-sites", value_text: "20", where: "", actor_id: "joana" })).toMatchObject({ ok: false, message: "Change the value or the source to save." });

    // A wrong source is corrected the same way.
    expect(changeFactValue(db, { fact_id: "app-sites", value_text: "20", where: "Facilities list, Sep 2026", actor_id: "joana" })).toMatchObject({ ok: true, message: "Source changed." });

    const u = undoFactValue(db, as("joana"), { batch: added.batch! });
    expect(u).toMatchObject({ ok: false, message: expect.stringContaining("has changed since") });
    const last = events("fact.source_set").at(-1)!;
    expect(undoFactValue(db, as("joana"), { batch: last.correlation_id })).toMatchObject({ ok: true, message: "The source of Sites is back as it was." });
    expect(row("app-sites").note).toBe("Facilities list");
    expect(withoutReversed(events("fact.source_set")).some((e) => e.event_id === last.event_id)).toBe(false);
    expect(undoFactValue(db, as("joana"), { batch: last.correlation_id })).toMatchObject({ ok: false, message: "That source is back already." });
  });

  it("marks a source set on a KB row, so the import keeps it, and Undo takes the mark back", () => {
    const { db, row } = setup();
    const r = changeFactValue(db, { fact_id: "headcount", value_text: "10,000+", where: "HR system, Nov 2026", actor_id: "joana" });
    expect(r.ok).toBe(true);
    const now = row("headcount");
    expect(now.set_in_app).toMatchObject({ note: { by: "joana" } });
    expect(now.set_in_app?.value).toBeUndefined();
    expect(keptFactFields({ ...now, note: "HR system, Jan 2026" }, now).note).toBe("HR system, Nov 2026");
    undoFactValue(db, as("joana"), { batch: r.batch! });
    expect(row("headcount")).toMatchObject({ note: "HR system, Jan 2026", set_in_app: null });
  });

  it("asks the judge with the fact's label and value when it has no source", async () => {
    const { db } = setup();
    addFact(db, { label: "Sites", value_text: "20", unit: "sites", where: "", owner_id: null, actor_id: "neil.brooks" });
    const questions: JudgeQuestion[][] = [];
    const gateway = {
      async generate() {
        throw new Error("not called");
      },
      async judge(_s: unknown, qs: JudgeQuestion[]): Promise<JudgeResult> {
        questions.push(qs);
        return { adapter: "typesafe", calibrated: true, answers: qs.map((q) => ({ kind: "choice" as const, id: q.id, choice: (q as { options: string[] }).options[0], probabilities: {} })), usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 } } as JudgeResult;
      },
    } as unknown as AiGateway;
    await numberCheck(db, gateway, "TSI runs 20 sites.", "test");
    const q = questions.flat().find((x) => x.kind === "choice") as { descriptions?: Record<string, string> };
    expect(q.descriptions?.Sites).toBe("Sites: 20");
  });

  it("a company value saves with no source, and the same value with words adds one without reading answers again", async () => {
    const { db } = setup();
    const fact_id = "headcount";
    const entry = db.insert(S.content_items).values({ title: "People (Canada)", content_type: "atomic_answer", content_text_or_reference: "TSI Canada has 10,000 employees.", content_hash: contentHash("People (Canada)", "x"), origin: "responsive_export", trust_status: "approved_trusted", line_of_business_tags: ["TSI_CANADA"] }).returning().get();
    await checkLibraryFacts(db, null);

    const set = setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "TSI_CANADA", value_text: "300", where: "" });
    expect(set.ok).toBe(true);
    expect(companyValueHasNoSource(companyValues(db, fact_id)[0])).toBe(true);
    const link = () => db.select().from(S.fact_links).where(and(eq(S.fact_links.content_item_id, entry.content_item_id), eq(S.fact_links.fact_id, fact_id))).get();
    const before = link();
    const reads = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "library.facts_changed")).all().length;
    const readsBefore = reads();

    const src = setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "TSI_CANADA", value_text: "300", where: "Canada HR list" });
    expect(src).toMatchObject({ ok: true, message: "TSI Canada's source for Employees added." });
    expect(companyValues(db, fact_id)[0]).toMatchObject({ value_text: "300", reason: "Canada HR list" });
    expect(link()).toEqual(before);
    expect(reads()).toBe(readsBefore);

    if (!src.ok) throw new Error(src.message);
    expect(undoCompanyValue(db, as("neil.ortiz"), { batch: src.batch })).toMatchObject({ ok: true, message: "TSI Canada's source for Employees is back as it was." });
    expect(companyValues(db, fact_id)[0]).toMatchObject({ value_text: "300", reason: null });
    expect(reads()).toBe(readsBefore);
  });

  it("a certification whose words stay the same but whose valid-through day moves is a value change, not a source change", () => {
    const { db, row } = setup();
    db.insert(S.facts_registry).values({ fact_id: "iso", label: "ISO 27001", value_text: "ISO 27001: aligned (not certified).", source: "app", governance: "verified", note: "Policy" }).run();
    db.insert(S.fact_certifications).values({ fact_id: "iso", standard: "iso_27001", status: "aligned", version: null, valid_through: null }).run();
    const r = changeFactValue(db, { fact_id: "iso", value_text: "ISO 27001: aligned (not certified).", where: "Policy", actor_id: "joana", certification: { status: "aligned", version: null, valid_through: "2027-06-30" } });
    expect(r.ok).toBe(true);
    expect(db.select().from(S.fact_certifications).where(eq(S.fact_certifications.fact_id, "iso")).get()?.valid_through).toBe("2027-06-30");
    expect(row("iso").note).toBe("Policy");
  });
});

