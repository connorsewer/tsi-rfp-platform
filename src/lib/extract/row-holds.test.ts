import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmInstruction } from "@/lib/export/compliance-matrix";
import { MATRIX_REVERSERS, setMatrixComply, setMatrixPrint, switchMatrix } from "@/lib/export/matrix";
import { markOptions } from "@/lib/write/checkbox-actions";
import { setExpert } from "@/lib/write/expert-undo";
import { assignQuestionOwners } from "@/lib/write/owners";
import { setSheetCost, setSheetMark } from "@/lib/export/sheet-marks";
import { setChecked } from "./checked";
import { setDestination } from "./destinations";
import { addRequirement, editRequirement, removeRequirement } from "./edit";
import { setHeadingPrint } from "./heading-print";
import { moveRequirements } from "./move";
import { setQuestionPrint } from "./question-print";
import { TOP_OF_LIST } from "./top-of-list";
import { decomposeRequirements } from "./requirements";
import { rereadRequirements } from "./reread";
import { COLUMN_HOLDS, EVENT_HOLDS, REQUIREMENT_FIELDS, type RequirementEvent } from "./row-holds";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";
import { holdingRows, RowsLeaseLost } from "@/lib/chain/rows-lease";

const WRITER: Principal = { person_id: "p-wyn", actor_id: "wyn.okafor", role: "writer", via: "button", correlation_id: "c-1" };

const LIST = ["Proposal requirements", "- Describe your platform.", "- Is the firm certified? ☐ Yes ☐ No", "- Bind each copy in a three-ring binder.", "- Describe your migration."].join("\n");
const KINDS = { P1: "heading", P2: "question", P3: "question", P4: "instruction", P5: "question" } as const;

const reader = () =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-036": (input: unknown) =>
        classified(
          (input as { passage_ids: string[] }).passage_ids.flatMap((id) => {
            const kind = KINDS[id as keyof typeof KINDS];
            return kind ? passageClass(id, { kind, heading_level: kind === "heading" ? 1 : null, continues: null, parent: id === "P1" ? null : "P1", category: "general", mandatory_level: "mandatory" }) : [];
          }),
        ),
      "AI-TASK-037": (input: unknown) => ({ status: "ok", failure: null, result: { passages: (input as { passage_ids: string[] }).passage_ids.map((id) => ({ id, kind: KINDS[id as keyof typeof KINDS] ?? "boilerplate" })) } }),
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

async function readOnce() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Invented Water District", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "drafting" }).returning().get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "wyn.okafor" }).run();
  const item = db
    .insert(S.package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "RFP.docx", normalized_display_name: "RFP", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
    .returning()
    .get();
  db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "paragraph", locator_value: "paragraph 1", text: LIST, char_count: LIST.length }).run();
  await decomposeRequirements(db, reader(), rfp.rfp_id, "c1");
  const row = (start: string) => db.select().from(S.requirements).all().find((r) => r.requirement_text.startsWith(start))!;
  return { db, rfp_id: rfp.rfp_id, title: row("Proposal requirements"), platform: row("Describe your platform"), certified: row("Is the firm certified"), binder: row("Bind each copy"), migration: row("Describe your migration") };
}

const readAgain = (db: Db, rfp_id: string) => rereadRequirements(db, reader(), rfp_id, "c2", "wyn.okafor");
const still = (db: Db, id: string) => db.select().from(S.requirements).where(eq(S.requirements.requirement_id, id)).get();

describe("Read again keeps the row a person's work rests on (D-603)", () => {
  it("replaces a row nobody worked on", async () => {
    const s = await readOnce();
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.migration.requirement_id)).toBeUndefined();
  });

  it("keeps a row whose Comply a person set, and what it says", async () => {
    const s = await readOnce();
    expect(setMatrixComply(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, comply: "exception" }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.binder.requirement_id)?.matrix_comply).toBe("exception");
  });

  it("keeps a row a person left out of the printed matrix", async () => {
    const s = await readOnce();
    expect(setMatrixPrint(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, print: false }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.binder.requirement_id)?.matrix_print).toBe(false);
  });

  it("keeps the boxes a person marked on a checkbox question", async () => {
    const s = await readOnce();
    s.db.update(S.requirements).set({ response_type: "checkbox" }).where(eq(S.requirements.requirement_id, s.certified.requirement_id)).run();
    expect(markOptions(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.certified.requirement_id, options: ["Yes"] }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.certified.requirement_id)?.options_chosen).toEqual(["Yes"]);
  });

  it("keeps an instruction a person confirmed the response meets", async () => {
    const s = await readOnce();
    expect(confirmInstruction(s.db, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, how: "Cover letter, page 2", actor_id: "wyn.okafor" }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.binder.requirement_id)).toBeDefined();
  });

  it("keeps the heading the matrix prints after", async () => {
    const s = await readOnce();
    expect(switchMatrix(s.db, WRITER, { rfp_id: s.rfp_id, on: true, after_requirement_id: s.title.requirement_id }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.title.requirement_id)).toBeDefined();
  });

  it("keeps a row an exhibit is tied to, and one a Word picture waits on", async () => {
    const s = await readOnce();
    s.db.insert(S.exhibit_ties).values({ exhibit_id: "ex-1", requirement_id: s.platform.requirement_id, rfp_id: s.rfp_id, tied_by: "wyn.okafor" }).run();
    s.db.insert(S.word_pictures).values({ document_import_id: "imp-1", rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, kind: "new_graphic", base_version: 1 }).run();
    await readAgain(s.db, s.rfp_id);
    expect([still(s.db, s.platform.requirement_id), still(s.db, s.migration.requirement_id)]).toEqual([expect.anything(), expect.anything()]);
  });
});

describe("Read again still replaces a row only Signet or an Undo touched (D-603)", () => {
  it("replaces a row Signet itself left out of the matrix", async () => {
    const s = await readOnce();
    expect(setMatrixPrint(s.db, { ...WRITER, actor_id: "export.matrix" }, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, print: false }).ok).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.binder.requirement_id)).toBeUndefined();
  });

  it("replaces a row whose matrix choice a person took back with Undo", async () => {
    const s = await readOnce();
    setMatrixPrint(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, print: false });
    const act = s.db.select().from(S.workflow_events).all().find((e) => e.event_type === "requirement.matrix_print_set")!;
    expect(MATRIX_REVERSERS["requirement.matrix_print_set"](s.db, act, { principal: WRITER, undoes_turn: "turn-1" })).toEqual({ ok: true });
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.binder.requirement_id)).toBeUndefined();
  });

  it("replaces a row whose exhibit was untied", async () => {
    const s = await readOnce();
    s.db.insert(S.exhibit_ties).values({ exhibit_id: "ex-1", requirement_id: s.platform.requirement_id, rfp_id: s.rfp_id, tied_by: "wyn.okafor", untied_by: "wyn.okafor", untied_at: "2026-01-02T00:00:00.000Z" }).run();
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, s.platform.requirement_id)).toBeUndefined();
  });
});

type Read = Awaited<ReturnType<typeof readOnce>>;
type Act = (s: Read) => { row: string; ok: unknown };
const NOT_A_PERSON_ACT = "not a person's act on the row";

const slot = (s: Read, id: string) =>
  s.db.update(S.requirements).set({ answer_slot: { sheet: "Sheet1", cell: "C2", marks: { partial: "D2", fully: "E2", no: "F2", cost: "G2" } } }).where(eq(S.requirements.requirement_id, id)).run();

const ACTS: Record<RequirementEvent, Act | typeof NOT_A_PERSON_ACT> = {
  "requirement.added": (s) => {
    const ok = addRequirement(s.db, { rfp_id: s.rfp_id, actor_id: WRITER.actor_id, after: s.platform.requirement_id, text: "Describe your backups.", kind: "question", mandatory_level: "mandatory" }).ok;
    return { row: s.db.select().from(S.requirements).all().find((r) => r.requirement_text === "Describe your backups.")!.requirement_id, ok };
  },
  "requirement.edited": (s) => ({ row: s.migration.requirement_id, ok: editRequirement(s.db, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, actor_id: WRITER.actor_id, text: "Describe your data migration.", kind: "question", mandatory_level: "mandatory" }).ok }),
  "requirement.removed": (s) => ({ row: s.migration.requirement_id, ok: removeRequirement(s.db, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, actor_id: WRITER.actor_id }).ok }),
  "requirement.moved": (s) => ({ row: s.migration.requirement_id, ok: moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: [s.migration.requirement_id], under: TOP_OF_LIST, actor_id: WRITER.actor_id }).ok }),
  "requirement.owner_assigned": (s) => ({ row: s.migration.requirement_id, ok: assignQuestionOwners(s.db, { rfp_id: s.rfp_id, scope: { kind: "questions", requirement_ids: [s.migration.requirement_id] }, owner_id: WRITER.actor_id, actor_id: WRITER.actor_id }).ok }),
  "requirement.expert_set": (s) => {
    setExpert(s.db, WRITER, still(s.db, s.migration.requirement_id)!, "none", new Date().toISOString());
    return { row: s.migration.requirement_id, ok: true };
  },
  "requirement.checked": (s) => {
    setChecked(s.db, WRITER, still(s.db, s.migration.requirement_id)!, true);
    return { row: s.migration.requirement_id, ok: true };
  },
  "requirement.destination_set": (s) => ({ row: s.migration.requirement_id, ok: setDestination(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, destination: "portal" }).ok }),
  "requirement.heading_print_set": (s) => ({ row: s.title.requirement_id, ok: setHeadingPrint(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.title.requirement_id, print: "hidden" }).ok }),
  "requirement.question_print_set": (s) => ({ row: s.migration.requirement_id, ok: setQuestionPrint(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, print: false }).ok }),
  "requirement.sheet_mark_set": (s) => {
    slot(s, s.migration.requirement_id);
    return { row: s.migration.requirement_id, ok: setSheetMark(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, mark: "fully" }).ok };
  },
  "requirement.sheet_cost_set": (s) => {
    slot(s, s.migration.requirement_id);
    return { row: s.migration.requirement_id, ok: setSheetCost(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.migration.requirement_id, cost: true }).ok };
  },
  "requirement.matrix_print_set": (s) => ({ row: s.binder.requirement_id, ok: setMatrixPrint(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, print: false }).ok }),
  "requirement.matrix_comply_set": (s) => ({ row: s.binder.requirement_id, ok: setMatrixComply(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, comply: "exception" }).ok }),
  "requirement.options_chosen_set": (s) => {
    s.db.update(S.requirements).set({ response_type: "checkbox" }).where(eq(S.requirements.requirement_id, s.certified.requirement_id)).run();
    return { row: s.certified.requirement_id, ok: markOptions(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.certified.requirement_id, options: ["Yes"] }).ok };
  },
  "requirement.compliance_confirmed": (s) => ({ row: s.binder.requirement_id, ok: confirmInstruction(s.db, { rfp_id: s.rfp_id, requirement_id: s.binder.requirement_id, how: "Cover letter, page 2", actor_id: WRITER.actor_id }).ok }),
  "requirement.matrix_link_confirmed": NOT_A_PERSON_ACT,
  "requirement.matrix_link_removed": NOT_A_PERSON_ACT,
  "requirement.text_confirmed": NOT_A_PERSON_ACT,
  "requirement.reworded_unlinked": NOT_A_PERSON_ACT,
  "requirement.compliance_reopened": NOT_A_PERSON_ACT,
  "requirement.compliance_suggested": NOT_A_PERSON_ACT,
};

describe("Read again keeps the row after every requirement act a person can do (D-603)", () => {
  const acts = Object.entries(ACTS).filter((e): e is [RequirementEvent, Act] => typeof e[1] === "function");

  it("has an act for every event whose hold reads rows", () => {
    expect(Object.keys(EVENT_HOLDS).filter((e) => typeof EVENT_HOLDS[e as RequirementEvent] === "function").sort()).toEqual(acts.map(([e]) => e).sort());
  });

  it.each(acts)("%s", async (event, act) => {
    const s = await readOnce();
    const { row, ok } = act(s);
    expect(ok).toBe(true);
    expect(s.db.select().from(S.workflow_events).all().some((e) => e.event_type === event && e.actor_id === WRITER.actor_id)).toBe(true);
    await readAgain(s.db, s.rfp_id);
    expect(still(s.db, row)).toBeDefined();
  });
});

describe("every way a person's work can name a requirement row is in row-holds.ts (D-603)", () => {
  it("lists every column that names a requirement", () => {
    const named = Object.values(S)
      .filter((v: unknown): v is SQLiteTable => v instanceof SQLiteTable)
      .flatMap((t) => {
        const { name, columns } = getTableConfig(t);
        return name === "requirements" ? [] : columns.filter((c) => c.name.includes("requirement")).map((c) => `${name}.${c.name}`);
      });
    const missing = named.filter((c) => !(c in COLUMN_HOLDS));
    expect(missing, `Add ${missing.join(", ")} to COLUMN_HOLDS in src/lib/extract/row-holds.ts: does a person's work there keep the row on Read again?`).toEqual([]);
  });

  it("names only columns the schema has", () => {
    const columns = new Set(
      Object.values(S)
        .filter((v: unknown): v is SQLiteTable => v instanceof SQLiteTable)
        .flatMap((t) => getTableConfig(t).columns.map((c) => `${getTableConfig(t).name}.${c.name}`)),
    );
    expect(Object.keys(COLUMN_HOLDS).filter((k) => !columns.has(k.split(".").slice(0, 2).join(".")))).toEqual([]);
  });

  it("holds a row for every event a person's column is set by", () => {
    const events = [...new Set(Object.values(REQUIREMENT_FIELDS).filter((f): f is keyof typeof EVENT_HOLDS => typeof f === "string" && f !== "read"))];
    expect(events.filter((e) => typeof EVENT_HOLDS[e] !== "function")).toEqual([]);
  });
});

describe("a Read again whose rows the queue gave to another read (D-604)", () => {
  it("writes nothing, and the list stands as it was", async () => {
    const s = await readOnce();
    const at = new Date().toISOString();
    const job = s.db.insert(S.jobs).values({ kind: "reread", rfp_id: s.rfp_id, correlation_id: "c2", status: "running", started_at: at, heartbeat_at: at, claimed_at: at }).returning().get();
    const rows = () => s.db.select().from(S.requirements).all();
    const before = rows();
    // The queue swept the stalled run's row and put it back in line.
    s.db.update(S.jobs).set({ status: "queued" }).where(eq(S.jobs.job_id, job.job_id)).run();
    await expect(holdingRows({ job_id: job.job_id, claimed_at: at }, () => readAgain(s.db, s.rfp_id))).rejects.toBeInstanceOf(RowsLeaseLost);
    expect(rows()).toEqual(before);
  });
});
