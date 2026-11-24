import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { writeFactRows } from "@/lib/retrieve/import";
import { setFactDetails } from "./details";
import { REGISTRY_REVERSERS, undoFactValue } from "./registry-undo";
import { changeFactValue } from "./stewardship";

const by = { principal: { person_id: "p", actor_id: "p", role: "writer", via: "button", correlation_id: "u" }, undoes_turn: "t1" } as unknown as Parameters<(typeof REGISTRY_REVERSERS)["library.facts_changed"]>[2];

describe("a reading of the answers after a fact changed (D-536)", () => {
  it("goes back with its value change, and refuses when no value change made it", () => {
    const db = openDb(":memory:");
    const read = (correlation_id: string) => {
      recordEvent(db, { correlation_id, event_type: "library.facts_changed", actor_type: "system", actor_id: "signet", related_object_type: "fact", related_object_id: "f1", metadata: {} });
      return db.select().from(S.workflow_events).all().at(-1)!;
    };
    expect(REGISTRY_REVERSERS["library.facts_changed"](db, read("import-1"), by)).toMatchObject({ ok: false });
    recordEvent(db, { correlation_id: "c1", event_type: "fact.value_changed", actor_type: "system", actor_id: "signet", related_object_type: "fact", related_object_id: "f1", metadata: {} });
    expect(REGISTRY_REVERSERS["library.facts_changed"](db, read("c1"), by)).toEqual({ ok: true });
  });
});

describe("a registry fact's value changed in the app (D-574)", () => {
  const fileRow = { fact_id: "rev", label: "Company revenue", value_text: "~$454M", value_number: 454e6, unit: "USD", source: "registry" as const, governance: "verified", as_of: null, note: "Reported." };
  const row = (db: ReturnType<typeof openDb>) => db.select().from(S.facts_registry).all().find((f) => f.fact_id === "rev")!;
  const lastChange = (db: ReturnType<typeof openDb>) => db.select().from(S.workflow_events).all().filter((e) => e.event_type === "fact.value_changed").at(-1)!;

  it("changes, stays through the next import, and Undo hands the value back to the file", () => {
    const db = openDb(":memory:");
    writeFactRows(db, [fileRow], { actor_id: "retrieve.import" });
    // Renamed first, so Undo of the value must keep the name's mark.
    setFactDetails(db, { fact_id: "rev", label: "TSI revenue", actor_id: "nikki.parker" });
    const r = changeFactValue(db, { fact_id: "rev", value_text: "$470M", where: "FY2025 audited statements", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Changed to $470M." });
    expect(row(db)).toMatchObject({ value_text: "$470M", value_number: 470e6, note: "FY2025 audited statements", set_in_app: { label: { by: "nikki.parker" }, value: { by: "nikki.parker" } } });

    // The file still says ~$454M; the import keeps what a person set in the app, and says so.
    expect(writeFactRows(db, [fileRow], { actor_id: "retrieve.import" }).kept).toEqual([{ label: "TSI revenue", file: "~$454M", app: "$470M" }]);
    expect(row(db)).toMatchObject({ label: "TSI revenue", value_text: "$470M", note: "FY2025 audited statements" });

    expect(REGISTRY_REVERSERS["fact.value_changed"](db, lastChange(db), by)).toEqual({ ok: true });
    expect(row(db).value_text).toBe("~$454M");
    expect(row(db).set_in_app).toEqual({ label: expect.objectContaining({ by: "nikki.parker" }) });
    // With the value's mark gone, the file owns the value again.
    writeFactRows(db, [{ ...fileRow, value_text: "~$460M", value_number: 460e6 }], { actor_id: "retrieve.import" });
    expect(row(db)).toMatchObject({ label: "TSI revenue", value_text: "~$460M" });
  });

  const lastOf = (db: ReturnType<typeof openDb>, t: string) => db.select().from(S.workflow_events).all().filter((e) => e.event_type === t && !(e.metadata as { undoes_turn?: string } | null)?.undoes_turn).at(-1)!;

  it("rename, then value, then Undo the rename: the value and its mark stay", () => {
    const db = openDb(":memory:");
    writeFactRows(db, [fileRow], { actor_id: "retrieve.import" });
    setFactDetails(db, { fact_id: "rev", label: "TSI revenue", actor_id: "nikki.parker" });
    changeFactValue(db, { fact_id: "rev", value_text: "$470M", where: "FY2025 statements", actor_id: "nikki.parker" });
    expect(REGISTRY_REVERSERS["fact.details_set"](db, lastOf(db, "fact.details_set"), by)).toEqual({ ok: true });
    expect(row(db)).toMatchObject({ label: "Company revenue", value_text: "$470M", set_in_app: { value: expect.objectContaining({ by: "nikki.parker" }) } });
    expect(Object.keys(row(db).set_in_app ?? {})).toEqual(["value"]);
  });

  it("value, then rename, then Undo the value, then Undo the rename: each goes back alone", () => {
    const db = openDb(":memory:");
    writeFactRows(db, [fileRow], { actor_id: "retrieve.import" });
    changeFactValue(db, { fact_id: "rev", value_text: "$470M", where: "FY2025 statements", actor_id: "nikki.parker" });
    setFactDetails(db, { fact_id: "rev", label: "TSI revenue", actor_id: "nikki.parker" });
    expect(REGISTRY_REVERSERS["fact.value_changed"](db, lastOf(db, "fact.value_changed"), by)).toEqual({ ok: true });
    expect(row(db)).toMatchObject({ label: "TSI revenue", value_text: "~$454M" });
    expect(Object.keys(row(db).set_in_app ?? {})).toEqual(["label"]);
    expect(REGISTRY_REVERSERS["fact.details_set"](db, lastOf(db, "fact.details_set"), by)).toEqual({ ok: true });
    expect(row(db)).toMatchObject({ label: "Company revenue", value_text: "~$454M", set_in_app: null });
  });

  it("the page's toast Undo puts the value back once", () => {
    const db = openDb(":memory:");
    writeFactRows(db, [fileRow], { actor_id: "retrieve.import" });
    const r = changeFactValue(db, { fact_id: "rev", value_text: "$470M", where: "FY2025 statements", actor_id: "nikki.parker" });
    expect(r.batch).toEqual(expect.any(String));
    expect(undoFactValue(db, by.principal, { batch: r.batch! })).toEqual({ ok: true, message: "Company revenue reads ~$454M again." });
    expect(row(db)).toMatchObject({ value_text: "~$454M", set_in_app: null });
    expect(undoFactValue(db, by.principal, { batch: r.batch! })).toMatchObject({ ok: false, message: "That value is back already." });
  });

  it("a fact added in the app gets no mark, as it has no file", () => {
    const db = openDb(":memory:");
    db.insert(S.facts_registry).values({ ...fileRow, fact_id: "app-rev", source: "app" }).run();
    expect(changeFactValue(db, { fact_id: "app-rev", value_text: "$470M", where: "x", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(db.select().from(S.facts_registry).all()[0].set_in_app).toBeNull();
  });
});
