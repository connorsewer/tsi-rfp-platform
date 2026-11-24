import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, ask_turns, intake_events, jobs, prompts, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { rawClient } from "@/lib/retrieve/fts";
import { txDb } from "@/lib/domain/tx";
import { declaredChange, removedEvents } from "@/lib/domain/event-chain";
import { recordEvent } from "@/lib/domain/events";
import { clearHeldMatches } from "@/lib/library/held-matches";
import { ENDED_BY_ERASURE, replaceWords } from "@/lib/ask/store";
import { likeOf, swapJson, swapText, usable, type Swap } from "@/lib/people/words";

/**
 * D-145. A super admin erases an RFP record that should never have been one: a test, a mistake,
 * junk from an import. Closing (close.ts) keeps the record and its history; deleting removes the
 * RFP and everything made for it (files, questions, drafts, expert questions, reviews, tasks,
 * decisions, the CRM link), so it leaves every list, Insights count, retrieval read and AI context
 * at once. What stays: the spend ledger (`ai_runs`, the money was spent, without the output it
 * bought), library entries a person filed from its answers (each is the library's now, deleted on
 * its own), and the Intake notice it came from, unlinked, with its files, so a mistaken delete can
 * be converted again.
 * Nothing is sent to the CRM: a linked record stays as it is there, and the sync leaves it out from
 * then on. One `rfp.deleted` event, with no rfp_id, is what's left to say who deleted what and when
 * (rule 7's one exception, like reset-demo's).
 *
 * The copies too: the prompts kept for reading its runs back that no other run
 * shares, and its name and id in Ask conversations about other things (across RFPs, Library,
 * Today), which say "a deleted RFP" instead. Its own Ask conversations go with it.
 */

/** The word a person types to confirm. */
export const DELETE_WORD = "delete";

export interface RfpDeletePreview {
  rfp_id: string;
  rfp_name: string;
  crm_record_id: string | null;
  practice: boolean;
  /** Plain counts of what goes with it, in the order the dialog lists them; zero counts are left out. */
  goes: Array<{ label: string; count: number }>;
  /** Why it can't be deleted right now, when it can't. */
  blocked: string | null;
}

/** Tables whose rows name the RFP, children before parents so foreign keys hold at every step. The archive reads the same list. */
export function rfpTables(db: Db): string[] {
  const client = rawClient(db);
  const tables = (
    client.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%fts%' and name not like '__drizzle%'`).all() as Array<{ name: string }>
  ).map((t) => t.name);
  const withRfp = tables.filter(
    (t) => t !== "rfp_opportunities" && KEEP.every((k) => k !== t) && (client.prepare(`select 1 from pragma_table_info(?) where name = 'rfp_id'`).get(t) as unknown) !== undefined,
  );
  // Anything that points at another of these tables goes first.
  const parentsOf = (t: string) => (client.prepare(`select "table" as parent from pragma_foreign_key_list(?)`).all(t) as Array<{ parent: string }>).map((r) => r.parent);
  const ordered: string[] = [];
  const visit = (t: string, seen = new Set<string>()) => {
    if (ordered.includes(t) || seen.has(t)) return;
    seen.add(t);
    for (const child of withRfp) if (child !== t && parentsOf(child).includes(t)) visit(child, seen);
    ordered.push(t);
  };
  for (const t of withRfp) visit(t);
  return ordered;
}

/** What its name and id read as in Ask conversations kept elsewhere. */
export const DELETED_RFP = "a deleted RFP";

/**
 * Its name and id, as words to take out of Ask. A one-word name stays: "Benefits" or
 * "Harbor" would rewrite every conversation that uses the word. The id always goes.
 */
function rfpSwaps(rfp: { rfp_id: string; rfp_name: string }): Swap[] {
  const name = rfp.rfp_name.trim();
  return [...(/\s/.test(name) ? [{ from: name, to: DELETED_RFP, kind: "name" as const }] : []), { from: rfp.rfp_id, to: DELETED_RFP, kind: "id" }];
}

/**
 * The Ask conversations, other than its own, that name it: what `replaceWords` would change,
 * found the same way (a LIKE first, then the exact match) without changing anything.
 */
function askMentions(db: Db, rfp_id: string, swaps: Swap[]): number {
  const live = usable(swaps);
  if (!live.length) return 0;
  const found = new Set<string>();
  const scan = (from: string, column: string, json: boolean, conversation: string) => {
    const any = sql.join(
      live.map((s) => sql`${sql.raw(column)} like ${likeOf(s)} escape '\\'`),
      sql` or `,
    );
    const rows = db.all<{ c: string; v: string }>(sql`select ${sql.raw(conversation)} as c, ${sql.raw(column)} as v from ${sql.raw(from)} where c.rfp_id is not ${rfp_id} and ${sql.raw(column)} is not null and (${any})`);
    for (const r of rows) if (json ? swapJson(r.v, live) !== null : swapText(r.v, live) !== r.v) found.add(r.c);
  };
  scan("ask_conversations c", "c.title", false, "c.conversation_id");
  scan("ask_turns t join ask_conversations c using (conversation_id)", "t.context", true, "c.conversation_id");
  scan("ask_turns t join ask_conversations c using (conversation_id)", "t.note", false, "c.conversation_id");
  scan("ask_parts p join ask_turns t using (turn_id) join ask_conversations c using (conversation_id)", "p.part", true, "c.conversation_id");
  return found.size;
}

/** A turn waiting on its person that the swap ended says why in these words, not erasure's. */
const ENDED_BY_DELETE = "Ended when an RFP it named was deleted";

/** Prompts kept for its runs that no run outside it shares. */
function promptsOnlyFor(db: Db, rfp_id: string) {
  return and(
    inArray(prompts.prompt_hash, db.select({ h: ai_runs.prompt_hash }).from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id))),
    sql`not exists (select 1 from ${ai_runs} where ${ai_runs.prompt_hash} = ${prompts.prompt_hash} and ${ai_runs.rfp_id} is not ${rfp_id})`,
  );
}

/** Kept on purpose: the spend ledger, and what TSI sent (D-152), which came from a download, not the RFP; it is only unlinked. */
const KEEP = ["ai_runs", "shipped_answers"];

const COUNTED: Array<{ table: string; one: string; many: string }> = [
  { table: "package_items", one: "package file", many: "package files" },
  { table: "requirements", one: "question or requirement", many: "questions and requirements" },
  { table: "response_items", one: "answer draft", many: "answer drafts and versions" },
  { table: "sme_questions", one: "expert question", many: "expert questions" },
  { table: "buyer_questions", one: "question for the buyer", many: "questions for the buyer" },
  { table: "review_requests", one: "review link", many: "review links" },
  { table: "tasks", one: "plan task", many: "plan tasks" },
  { table: "bid_decisions", one: "bid decision", many: "bid decisions" },
  { table: "outcome_records", one: "outcome", many: "outcomes" },
  { table: "workflow_events", one: "history event", many: "history events" },
];

export function rfpDeletePreview(db: Db, rfp_id: string): RfpDeletePreview | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const count = (table: string) => db.all<{ n: number }>(sql`select count(*) as n from ${sql.identifier(table)} where rfp_id = ${rfp_id}`)[0]?.n ?? 0;
  const goes = COUNTED.map(({ table, one, many }) => ({ n: count(table), one, many }))
    .filter((g) => g.n > 0)
    .map(({ n, one, many }) => ({ label: n === 1 ? one : many, count: n }));
  const outputs = db.all<{ n: number }>(sql`select count(*) as n from ${ai_runs} where ${ai_runs.rfp_id} = ${rfp_id} and ${ai_runs.output} is not null`)[0]?.n ?? 0;
  if (outputs) goes.push({ label: outputs === 1 ? "AI output (what the run cost stays)" : "AI outputs (what the runs cost stays)", count: outputs });
  const kept = db.select({ n: sql<number>`count(*)` }).from(prompts).where(promptsOnlyFor(db, rfp_id)).get()?.n ?? 0;
  if (kept) goes.push({ label: kept === 1 ? "kept prompt" : "kept prompts", count: kept });
  const mentions = askMentions(db, rfp_id, rfpSwaps(rfp));
  if (mentions) goes.push({ label: mentions === 1 ? `other Ask conversation will say "${DELETED_RFP}" instead` : `other Ask conversations will say "${DELETED_RFP}" instead`, count: mentions });
  const crm = count("zoho_rfp_records");
  if (rfp.zoho_rfp_record_id || crm) goes.push({ label: "link to its CRM record", count: 1 });
  const practice = count("practice_rfps") > 0;
  const running = db.all<{ n: number }>(sql`select count(*) as n from ${jobs} where ${jobs.rfp_id} = ${rfp_id} and ${jobs.status} = 'running'`)[0]?.n ?? 0;
  return {
    rfp_id,
    rfp_name: rfp.rfp_name,
    crm_record_id: rfp.zoho_rfp_record_id,
    practice,
    goes,
    blocked: running ? "Work is running on this RFP. Delete it once that finishes." : null,
  };
}

export type DeleteResult = { ok: true; message: string } | { ok: false; message: string };

export function deleteRfp(
  db: Db,
  input: { rfp_id: string; confirm: string; actor_id: string },
  /** Where package, export and upload files live. Null leaves files alone (tests, copies of the database). */
  dataDir: string | null = path.join(process.cwd(), "data"),
): DeleteResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const preview = rfpDeletePreview(db, input.rfp_id);
  if (!preview) return { ok: false, message: "That RFP does not exist." };
  if (input.confirm.trim().toLowerCase() !== DELETE_WORD) return { ok: false, message: `Type "${DELETE_WORD}" to confirm.` };
  if (preview.blocked) return { ok: false, message: preview.blocked };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;
  const crmRecords = db
    .all<{
      id: string;
    }>(sql`select zoho_record_id as id from zoho_rfp_records where rfp_id = ${rfp.rfp_id}`)
    .map((r) => r.id);
  const crm_record_ids = [...new Set([rfp.zoho_rfp_record_id, ...crmRecords].filter((x): x is string => !!x))];
  const id = rfp.rfp_id;
  const tables = rfpTables(db);

  db.transaction((tx) => {
    const t = txDb(tx);
    // The Inbox's stored matches were worked out for this RFP's answers too.
    clearHeldMatches(db);
    // Written first, so it lists the events below while they still exist, and links to the newest.
    recordEvent(tx, {
      correlation_id: id,
      rfp_id: null,
      event_type: "rfp.deleted",
      previous_state: rfp.lifecycle_state,
      actor_type: "user",
      actor_id: input.actor_id,
      reason: `Deleted "${rfp.rfp_name}".`,
      related_object_type: "rfp_opportunity",
      related_object_id: id,
      metadata: {
        rfp_name: rfp.rfp_name,
        issuer_name: rfp.issuer_name,
        solicitation_number: rfp.solicitation_number,
        crm_record_ids,
        practice: preview.practice,
        removed: Object.fromEntries(preview.goes.map((g) => [g.label, g.count])),
        // What this takes out of the event chain, so the chain still verifies across the gap.
        removed_events: removedEvents(t, id),
      },
    });
    declaredChange(t, "rfp_delete", () => {
      // Source references carry no rfp_id: the ones captured from this RFP's files and the ones its rows cite.
      t.run(sql`delete from source_references where source_object_type = 'package_item' and source_object_id in (select package_item_id from package_items where rfp_id = ${id})`);
      for (const table of ["extracted_fields", "requirements", "required_artifacts", "requirement_gates", "triage_decision_packages", "response_items"])
        t.run(
          sql`delete from source_references where source_reference_id in (select value from ${sql.identifier(table)}, json_each(${sql.identifier(table)}.source_reference_ids) where ${sql.identifier(table)}.rfp_id = ${id})`,
        );
      // An upload's proposed changes hang off the upload, which is the row with the rfp_id.
      t.run(sql`delete from document_import_changes where document_import_id in (select document_import_id from document_imports where rfp_id = ${id})`);
      // D-222: an exhibit's files hang off the exhibit, which is the row with the rfp_id.
      t.run(sql`delete from exhibit_versions where exhibit_id in (select exhibit_id from rfp_exhibits where rfp_id = ${id})`);
      for (const table of tables) t.run(sql`delete from ${sql.identifier(table)} where rfp_id = ${id}`);
      // Writer view W2: a fact's value kept for this RFP is keyed by scope, not rfp_id.
      t.run(sql`delete from fact_values where scope = 'rfp' and scope_id = ${id}`);
      // The notice changed now: its files' keep-time (retention) runs from the deletion, not the conversion.
      tx.update(intake_events).set({ converted_rfp_id: null, updated_at: new Date().toISOString() }).where(eq(intake_events.converted_rfp_id, id)).run();
      t.run(sql`update shipped_answers set rfp_id = null where rfp_id = ${id}`);
      tx.delete(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).run();
    });
    // The spend ledger keeps what each run cost, not what it wrote; its prompts go unless another run shares them.
    tx.delete(prompts).where(promptsOnlyFor(t, id)).run();
    tx.update(ai_runs).set({ output: null }).where(and(eq(ai_runs.rfp_id, id), isNotNull(ai_runs.output))).run();
    // Its own conversations went with its rows; the rest stop naming it.
    const at = new Date();
    replaceWords(tx, rfpSwaps(rfp), at);
    tx.update(ask_turns).set({ note: ENDED_BY_DELETE }).where(and(eq(ask_turns.note, ENDED_BY_ERASURE), eq(ask_turns.finished_at, at.toISOString()))).run();
  });

  if (dataDir) for (const dir of ["packages", "exports", "uploads", "ocr", "exhibits"]) fs.rmSync(path.join(dataDir, dir, id), { recursive: true, force: true });
  return { ok: true, message: `Deleted "${rfp.rfp_name}".` };
}

/** CRM record ids whose RFP a person deleted here. The CRM sync leaves them out (D-145), except as D-296 says. */
export function deletedCrmRecordIds(db: Db): Set<string> {
  const rows = db.all<{ id: string }>(sql`select value as id from ${workflow_events}, json_each(${workflow_events.metadata}, '$.crm_record_ids') where ${workflow_events.event_type} = 'rfp.deleted'`);
  return new Set(rows.map((r) => r.id));
}

/**
 * D-296: deleted records the sync has since seen marked as future in the CRM (`crm.future_held`,
 * newer than the record's latest delete). Each comes in once the CRM says it's live, as a new RFP.
 * D-346: so does one a person let in again (`crm.deleted_released`). A later delete keeps it out again.
 */
export function releasedCrmRecordIds(db: Db): Set<string> {
  const rows = db.all<{ id: string }>(sql`
    select h.related_object_id as id from ${workflow_events} h
    where h.event_type in ('crm.future_held', 'crm.deleted_released')
      and h.sequence > coalesce((
        select max(d.sequence) from ${workflow_events} d, json_each(d.metadata, '$.crm_record_ids') r
        where d.event_type = 'rfp.deleted' and r.value = h.related_object_id
      ), -1)`);
  return new Set(rows.map((r) => r.id));
}

/** D-346: the RFP deleted here for a CRM record, from its latest delete (its name and the delete's sequence), or null when none was. */
export function deletedCrmRecord(db: Db, crm_record_id: string): { name: string; sequence: number } | null {
  const row = db.get<{ name: string | null; sequence: number }>(sql`
    select json_extract(d.metadata, '$.rfp_name') as name, d.sequence as sequence from ${workflow_events} d, json_each(d.metadata, '$.crm_record_ids') r
    where d.event_type = 'rfp.deleted' and r.value = ${crm_record_id}
    order by d.sequence desc limit 1`);
  return row ? { name: row.name ?? "", sequence: row.sequence } : null;
}

/**
 * D-346: deleted RFPs whose name holds these words, newest first, for Ask, which has only the name
 * a person says. One per delete, by its first CRM record (the RFP's own link); records already let in
 * again, or deleted again later, are left out.
 */
export function deletedCrmRecordsNamed(db: Db, words: string): Array<{ crm_record_id: string; name: string }> {
  const want = words.trim().toLowerCase();
  if (!want) return [];
  const released = releasedCrmRecordIds(db);
  const rows = db.all<{ sequence: number; id: string; name: string | null }>(sql`
    select d.sequence as sequence, r.value as id, json_extract(d.metadata, '$.rfp_name') as name from ${workflow_events} d, json_each(d.metadata, '$.crm_record_ids') r
    where d.event_type = 'rfp.deleted' order by d.sequence desc, r.key`);
  const seenRecord = new Set<string>();
  const seenDelete = new Set<number>();
  const out: Array<{ crm_record_id: string; name: string }> = [];
  for (const r of rows) {
    const first = !seenDelete.has(r.sequence);
    seenDelete.add(r.sequence);
    // A record's latest delete is the one that counts.
    const latest = !seenRecord.has(r.id);
    seenRecord.add(r.id);
    if (!first || !latest || released.has(r.id) || !(r.name ?? "").toLowerCase().includes(want)) continue;
    out.push({ crm_record_id: r.id, name: r.name ?? "" });
  }
  return out;
}

/** A record let in again, or one D-296 holds, comes in once the CRM says it is live. */
export const ALREADY_RELEASED = "That CRM record is already let in. The sync adds it once the CRM says the RFP is live.";

export type ReleaseResult = { ok: true; message: string; name: string } | { ok: false; message: string };

/**
 * D-346: a person lets a CRM record whose RFP was deleted here come in again. The next sync adds it
 * as a new RFP from what the CRM holds; nothing the deleted RFP held comes back. A record the CRM
 * still marks as future waits until the CRM says it is live, as D-296 says.
 */
export function releaseDeletedCrmRecord(db: Db, input: { crm_record_id: string; actor_id: string }): ReleaseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const deleted = deletedCrmRecord(db, input.crm_record_id);
  if (!deleted) return { ok: false, message: "No RFP was deleted here for that CRM record." };
  if (releasedCrmRecordIds(db).has(input.crm_record_id)) return { ok: false, message: ALREADY_RELEASED };
  const name = deleted.name;
  recordEvent(db, {
    correlation_id: input.crm_record_id,
    rfp_id: null,
    event_type: "crm.deleted_released",
    actor_type: "user",
    actor_id: input.actor_id,
    reason: `Let the CRM record for "${name}" come in again`,
    related_object_type: "crm_record",
    related_object_id: input.crm_record_id,
    metadata: { zoho_record_id: input.crm_record_id, deleted_rfp_name: name },
  });
  return { ok: true, name, message: `Added "${name}" again. The next sync brings it in as a new RFP. The old files and answers do not come back.` };
}
