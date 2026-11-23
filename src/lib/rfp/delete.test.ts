import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { closeRfp } from "./close";
import { keepPrompt } from "@/lib/ai-gateway/prompts";
import { ENDED_BY_ERASURE } from "@/lib/ask/store";
import { DELETED_RFP, deleteRfp, deletedCrmRecordIds, rfpDeletePreview } from "./delete";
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
      start_at: "2026-09-01T16:00:00.000Z",
      due_at: "2026-09-30T16:00:00.000Z",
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
    (db as unknown as { $client: import("better-sqlite3").Database }).$client.prepare(`insert into held_matches (name, key, stamp, match, put_at) values ('inbox@1', 'k', 's', 'null', 0)`).run();
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: " Delete ", actor_id: NIKKI }, null)).toMatchObject({ ok: true });
    // The Inbox's stored matches were worked out for its answers too.
    expect((db as unknown as { $client: import("better-sqlite3").Database }).$client.prepare(`select count(*) as n from held_matches`).get()).toEqual({ n: 0 });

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
    db.update(S.intake_events).set({ converted_rfp_id: rfp.rfp_id, updated_at: "2026-01-01T00:00:00.000Z" }).run();
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);
    const after = db.select().from(S.intake_events).get();
    expect(after).toMatchObject({ converted_rfp_id: null });
    // The notice's files wait out their keep-time from the deletion, not the conversion.
    expect(Date.now() - Date.parse(after!.updated_at)).toBeLessThan(60_000);
  });
});

describe("the copies go too", () => {
  const run = (rfp_id: string | null, prompt_hash: string, output: unknown) => ({
    rfp_id, correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate" as const, provider: "openai" as const,
    model_id: "m", prompt_hash, schema_version: "1", status: "ok" as const, cost_usd: 0.02, output,
  });
  const talk = (db: Db, scope: "rfp" | "across", rfp_id: string | null, title: string, said: string, status: "done" | "needs_you" = "done") => {
    const c = db.insert(S.ask_conversations).values({ person_id: "p1", actor_id: NIKKI, scope, rfp_id, title }).returning().get();
    const turn_id = `ask.${NIKKI}.${c.conversation_id}`;
    db.insert(S.ask_turns).values({ turn_id, conversation_id: c.conversation_id, ordinal: 0, actor_id: NIKKI, status, tier: "fast", context: { path: "/rfps" } }).run();
    db.insert(S.ask_parts).values({ turn_id, role: "assistant", step: 0, ordinal: 0, part: { type: "text", text: said } }).run();
    return { conversation_id: c.conversation_id, turn_id };
  };

  it("drops what its AI runs wrote and its unshared prompts, and keeps what they cost", () => {
    const db = openDb(":memory:");
    const { rfp } = addRfp(db, "Test junk");
    const other = addRfp(db, "Harbor County").rfp;
    for (const h of ["mine", "shared", "theirs"]) keepPrompt(db, { prompt_hash: h.padEnd(64, "0"), task_id: "t", task_version: "1", system: "s", user: h });
    db.insert(S.ai_runs).values([
      run(rfp.rfp_id, "mine".padEnd(64, "0"), { text: "Our approach for Test junk" }),
      run(rfp.rfp_id, "shared".padEnd(64, "0"), { text: "x" }),
      run(null, "shared".padEnd(64, "0"), null),
      run(other.rfp_id, "theirs".padEnd(64, "0"), { text: "y" }),
    ]).run();

    const goes = rfpDeletePreview(db, rfp.rfp_id)!.goes;
    expect(goes).toEqual(expect.arrayContaining([{ label: "AI outputs (what the runs cost stays)", count: 2 }, { label: "kept prompt", count: 1 }]));
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);

    const runs = db.select().from(S.ai_runs).all();
    expect(runs).toHaveLength(4);
    expect(runs.filter((r) => r.rfp_id === rfp.rfp_id).map((r) => [r.output, r.cost_usd])).toEqual([[null, 0.02], [null, 0.02]]);
    expect(runs.find((r) => r.rfp_id === other.rfp_id)!.output).toEqual({ text: "y" });
    expect(db.select({ h: S.prompts.prompt_hash }).from(S.prompts).all().map((r) => r.h.replace(/0+$/, "")).sort()).toEqual(["shared", "theirs"]);
  });

  it("takes its name and id out of other Ask conversations, and its own go with it", () => {
    const db = openDb(":memory:");
    const { rfp } = addRfp(db, "Test junk County");
    const own = talk(db, "rfp", rfp.rfp_id, "Pricing", "Test junk County wants a fee.");
    const across = talk(db, "across", null, "Compare Test junk County", `See /rfps/${rfp.rfp_id}/review.`);
    const waiting = talk(db, "across", null, "Due dates", "Should I add a task to Test junk County?", "needs_you");
    const quiet = talk(db, "across", null, "Harbor", "Nothing about it.", "needs_you");

    expect(rfpDeletePreview(db, rfp.rfp_id)!.goes).toContainEqual({ label: `other Ask conversations will say "${DELETED_RFP}" instead`, count: 2 });
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);

    expect(db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, own.conversation_id)).get()).toBeUndefined();
    expect(db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, own.turn_id)).get()).toBeUndefined();
    const text = JSON.stringify([db.select().from(S.ask_conversations).all(), db.select().from(S.ask_parts).all()]);
    expect(text).not.toMatch(/Test junk/);
    expect(text).not.toContain(rfp.rfp_id);
    expect(db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, across.conversation_id)).get()!.title).toBe(`Compare ${DELETED_RFP}`);
    const ended = db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, waiting.turn_id)).get()!;
    expect(ended).toMatchObject({ status: "stopped", note: "Ended when an RFP it named was deleted" });
    expect(ended.note).not.toBe(ENDED_BY_ERASURE);
    expect(db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, quiet.turn_id)).get()!.status).toBe("needs_you");
  });

  it("leaves a one-word name alone, since other conversations use the word, and still takes out its id", () => {
    const db = openDb(":memory:");
    const { rfp } = addRfp(db, "Benefits");
    const across = talk(db, "across", null, "Benefits questions", `Benefits RFP is at /rfps/${rfp.rfp_id}.`);
    expect(rfpDeletePreview(db, rfp.rfp_id)!.goes).toContainEqual({ label: `other Ask conversation will say "${DELETED_RFP}" instead`, count: 1 });
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);
    expect(db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, across.conversation_id)).get()!.title).toBe("Benefits questions");
    expect(JSON.stringify(db.select().from(S.ask_parts).all())).toContain(`Benefits RFP is at /rfps/${DELETED_RFP}.`);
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

describe("nothing left behind (D-160)", () => {
  /**
   * The delete clears every table with an rfp_id. A row that hangs off an RFP's rows without one
   * is the gap: each such column is listed here with how the delete handles it. A new table or
   * column that points at an RFP's rows without an rfp_id fails this test until the delete covers
   * it and the list says how.
   */
  const INDIRECT: Record<string, string> = {
    "source_references.source_object_id": "deleted with the RFP's files and the rows that cite them",
    "document_import_changes.document_import_id": "deleted with the RFP's uploads",
    "document_import_changes.target_id": "deleted with the RFP's uploads",
    "intake_events.ai_run_id": "the spend ledger stays on purpose",
    "library_company_reads.ai_run_id": "a library read, never an RFP's run (D-202)",
    "picture_reads.ai_run_id": "a picture's read, kept by its bytes and shared by every RFP and library answer that has them (D-234)",
    "content_item_versions.related_object_id": "a library entry filed from an answer is the library's now",
    "content_embeddings.owner_id": "library entries and their passages only",
    "content_items.owner_id": "a person",
    "fact_stewardship.owner_id": "a person",
    "ask_notes.owner_id": "a person",
    "exhibit_versions.exhibit_id": "deleted with the RFP's exhibits",
    "intake_events.recommended_owner_id": "a person",
    "domain_owners.domain_owner_id": "its own key",
    "ask_turns.conversation_id": "deleted with its conversation (on delete cascade), and its parts with it",
    "feedback_replies.note_id": "deleted with its feedback note (on delete cascade), which goes with the RFP it names (D-239)",
    "expert_statement_answers.statement_id": "deleted with its statement (on delete cascade), which goes with the RFP (D-338)",
    "expert_statement_answers.review_id": "deleted with its statement (on delete cascade); the link it came through goes with the RFP (D-338)",
    "prompts.task_id": "an AI task's name (AI-TASK-…), not a task row; a prompt only the RFP's runs used goes with it (G-11c), a shared one stays until retention clears it",
  };
  const KEPT = new Set(["ai_runs", "shipped_answers"]);

  it("knows every column that can point at an RFP's rows without naming the RFP", () => {
    const db = openDb(":memory:");
    const client = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
    const tables = (
      client.prepare(`select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '%fts%' and name not like '__drizzle%'`).all() as Array<{ name: string }>
    ).map((t) => t.name);
    const cols = (t: string) => client.prepare(`select name, pk from pragma_table_info(?)`).all(t) as Array<{ name: string; pk: number }>;
    const hasRfp = (t: string) => cols(t).some((c) => c.name === "rfp_id");
    // The keys of every row the delete removes: an id column elsewhere with one of these names points at an RFP's rows.
    const owned = new Set<string>();
    for (const t of tables) {
      if (KEPT.has(t) || !(t === "rfp_opportunities" || hasRfp(t))) continue;
      const pk = cols(t).filter((c) => c.pk);
      if (pk.length === 1) owned.add(pk[0].name);
    }
    owned.add("ai_run_id");
    const found: string[] = [];
    for (const t of tables) {
      if (hasRfp(t)) continue;
      for (const c of cols(t)) if ((owned.has(c.name) && !c.pk) || /(object_id|target_id|owner_id)$/.test(c.name)) found.push(`${t}.${c.name}`);
    }
    expect(found.sort()).toEqual(Object.keys(INDIRECT).sort());
  });

  it("leaves no row pointing at a row it removed", () => {
    const db = openDb(":memory:");
    const client = (db as unknown as { $client: import("better-sqlite3").Database }).$client;
    const { rfp, item, q, a } = addRfp(db, "Test junk", { zoho_rfp_record_id: "Z-1" });
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "Z-1", rfp_id: rfp.rfp_id, row: {} }).run();
    addRfp(db, "Harbor County");
    const gone = [rfp.rfp_id, item.package_item_id, q.requirement_id, a.response_item_id];
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: NIKKI }, null).ok).toBe(true);
    const tables = (
      client.prepare(`select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '%fts%' and name not like '__drizzle%'`).all() as Array<{ name: string }>
    ).map((t) => t.name);
    for (const t of tables) {
      if (KEPT.has(t)) continue;
      for (const { name } of client.prepare(`select name from pragma_table_info(?)`).all(t) as Array<{ name: string }>) {
        if (!name.endsWith("_id")) continue;
        // The one rfp.deleted event says what went, by id.
        const only = t === "workflow_events" ? ` and event_type != 'rfp.deleted'` : "";
        const n = (client.prepare(`select count(*) as n from "${t}" where "${name}" in (${gone.map(() => "?").join(",")})${only}`).get(...gone) as { n: number }).n;
        expect(n, `${t}.${name}`).toBe(0);
      }
    }
  });
});
