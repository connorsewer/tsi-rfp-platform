import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { closeRfp } from "./close";
import { deleteRfp, deletedCrmRecordIds, rfpDeletePreview } from "./delete";
import { duplicateIds } from "./duplicates";
import { funnel } from "@/lib/insights/leadership";

const NIKKI = "nikki.parker";

function addRfp(db: Db, name: string, extra: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) {
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({
      rfp_name: name,
      issuer_name: name,
      lifecycle_state: "drafting",
      ...extra,
    })
    .returning()
    .get();
  const item = db
    .insert(S.package_items)
    .values({
      rfp_id: rfp.rfp_id,
      source_type: "manual_upload",
      normalized_display_name: "RFP.pdf",
      captured_by: NIKKI,
      storage_reference: `data/packages/${rfp.rfp_id}/x/RFP.pdf`,
    })
    .returning()
    .get();
  db.insert(S.document_chunks)
    .values({
      package_item_id: item.package_item_id,
      rfp_id: rfp.rfp_id,
      ordinal: 0,
      locator_type: "page",
      locator_value: "1",
      text: "Describe your collections approach.",
      char_count: 34,
    })
    .run();
  const ref = db
    .insert(S.source_references)
    .values({
      source_object_type: "package_item",
      source_object_id: item.package_item_id,
      locator_type: "page",
      locator_value: "1",
      captured_by: "extract.requirements",
    })
    .returning()
    .get();
  const q = db
    .insert(S.requirements)
    .values({
      rfp_id: rfp.rfp_id,
      requirement_text: "Describe your collections approach.",
      normalized_requirement: "collections approach",
      category: "operations",
      source_reference_ids: [ref.source_reference_id],
    })
    .returning()
    .get();
  const a = db
    .insert(S.response_items)
    .values({
      rfp_id: rfp.rfp_id,
      requirement_id: q.requirement_id,
      response_text: "We call first.",
      status: "approved",
    })
    .returning()
    .get();
  db.insert(S.answer_outcome_marks)
    .values({
      rfp_id: rfp.rfp_id,
      requirement_id: q.requirement_id,
      response_item_id: a.response_item_id,
      mark: "reuse",
      marked_by: NIKKI,
    })
    .run();
  db.insert(S.tasks)
    .values({
      rfp_id: rfp.rfp_id,
      task_type: "draft",
      title: "Draft",
      start_at: "2026-09-01",
      due_at: "2026-09-30",
    })
    .run();
  db.insert(S.workflow_events)
    .values({
      correlation_id: rfp.rfp_id,
      rfp_id: rfp.rfp_id,
      event_type: "rfp.created",
      actor_type: "user",
      actor_id: NIKKI,
    })
    .run();
  return { rfp, item, q, a };
}

describe("deleting an RFP (D-145)", () => {
  it("previews what goes, asks for the word, and leaves nothing that names it", () => {
    const db = openDb(":memory:");
    const { rfp } = addRfp(db, "Test junk", { zoho_rfp_record_id: "Z-1" });
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "Z-1", rfp_id: rfp.rfp_id, row: {} }).run();
    const other = addRfp(db, "Harbor County");
    db.insert(S.ai_runs)
      .values({
        rfp_id: rfp.rfp_id,
        correlation_id: "c",
        task_id: "AI-TASK-009",
        task_version: "1",
        kind: "generate",
        provider: "openai",
        model_id: "m",
        prompt_hash: "h",
        schema_version: "1",
        status: "ok",
        cost_usd: 0.02,
      })
      .run();

    const preview = rfpDeletePreview(db, rfp.rfp_id)!;
    expect(preview.goes.map((g) => g.label)).toEqual(expect.arrayContaining(["package file", "question or requirement", "answer draft", "plan task", "link to its CRM record"]));
    expect(preview.crm_record_id).toBe("Z-1");

    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "yes", actor_id: NIKKI }, null).ok).toBe(false);
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: " Delete ", actor_id: NIKKI }, null)).toMatchObject({ ok: true });

    // No table but the spend ledger and the one audit event still names it.
    const client = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
    const tables = (
      client.prepare(`select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '%fts%' and name not like '__drizzle%'`).all() as Array<{ name: string }>
    ).map((t) => t.name);
    for (const t of tables) {
      if (t === "ai_runs") continue;
      const cols = (client.prepare(`select name from pragma_table_info(?)`).all(t) as Array<{ name: string }>).map((c) => c.name);
      if (cols.includes("rfp_id")) expect(client.prepare(`select count(*) as n from "${t}" where rfp_id = ?`).get(rfp.rfp_id), t).toEqual({ n: 0 });
    }
    expect(db.select().from(S.source_references).all()).toHaveLength(1); // the other RFP's
    expect(client.prepare(`pragma foreign_key_check`).all()).toEqual([]);
    expect(db.select().from(S.ai_runs).all()).toHaveLength(1);
    expect(
      db
        .select()
        .from(S.rfp_opportunities)
        .all()
        .map((r) => r.rfp_id),
    ).toEqual([other.rfp.rfp_id]);
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.deleted")).get()!;
    expect(ev).toMatchObject({
      rfp_id: null,
      actor_id: NIKKI,
      related_object_id: rfp.rfp_id,
      metadata: { rfp_name: "Test junk", crm_record_ids: ["Z-1"] },
    });
    expect(deletedCrmRecordIds(db)).toEqual(new Set(["Z-1"]));
  });

  it("won't delete while work runs on it, and removes its files", () => {
    const db = openDb(":memory:");
    const { rfp } = addRfp(db, "Test junk");
    const job = db
      .insert(S.jobs)
      .values({
        rfp_id: rfp.rfp_id,
        kind: "extract",
        status: "running",
        correlation_id: "c",
        payload: {},
      } as typeof S.jobs.$inferInsert)
      .returning()
      .get();
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null)).toMatchObject({ ok: false, message: expect.stringContaining("running") });
    db.update(S.jobs).set({ status: "succeeded" }).where(eq(S.jobs.job_id, job.job_id)).run();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-del-"));
    fs.mkdirSync(path.join(dir, "packages", rfp.rfp_id, "x"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(dir, "packages", rfp.rfp_id, "x", "RFP.pdf"), "pdf");
    fs.mkdirSync(path.join(dir, "packages", "keep"), { recursive: true });
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, dir).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, "packages", rfp.rfp_id))).toBe(false);
    expect(fs.existsSync(path.join(dir, "packages", "keep"))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("unlinks the Intake notice it came from and keeps the notice", () => {
    const db = openDb(":memory:");
    const notice = db
      .insert(S.intake_events)
      .values({
        source_channel: "sales_forward",
        source_name: "Test",
        subject_line: "RFP",
      } as typeof S.intake_events.$inferInsert)
      .returning()
      .get();
    const { rfp } = addRfp(db, "Test junk", {
      intake_event_id: notice.intake_event_id,
    });
    db.update(S.intake_events).set({ converted_rfp_id: rfp.rfp_id }).run();
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);
    expect(db.select().from(S.intake_events).get()).toMatchObject({
      converted_rfp_id: null,
    });
  });
});

describe("duplicates stay out of the counts (D-145)", () => {
  it("drops an RFP closed as a duplicate from the funnel, and only that one", () => {
    const db = openDb(":memory:");
    const a = addRfp(db, "Harbor County").rfp;
    const b = addRfp(db, "Harbor County (again)").rfp;
    const c = addRfp(db, "Bay City").rfp;
    closeRfp(db, {
      rfp_id: b.rfp_id,
      reason: "duplicate",
      note: "",
      actor_id: NIKKI,
    });
    closeRfp(db, {
      rfp_id: c.rfp_id,
      reason: "cancelled",
      note: "Buyer pulled it",
      actor_id: NIKKI,
    });
    expect(duplicateIds(db)).toEqual(new Set([b.rfp_id]));
    expect(funnel(db).steps.find((s) => s.key === "received")!.count).toBe(2);
    expect(db.all<{ n: number }>(sql`select count(*) as n from rfp_opportunities`)[0].n).toBe(3);
    expect(a.rfp_id).toBeTruthy();
  });
});
