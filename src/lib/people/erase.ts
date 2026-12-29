import { and, eq, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import fs from "node:fs";
import path from "node:path";
import type { Tx } from "@/lib/domain/tx";
import { erase as eraseEntries, refDigest, removeFiles } from "@/lib/library/delete";
import { clearHeldMatches } from "@/lib/library/held-matches";
import { libraryDocuments } from "@/lib/library/artifact-match";
import { sameName } from "@/lib/library/key-personnel";
import { membershipsOf } from "./departments";
import { accounts, agent_keys, ask_notes, ask_turns, content_items, domain_owners, expert_desks, expert_pages, fact_stewardship, feedback_notes, feedback_replies, insight_tables, people, requirements, review_requests, rfp_opportunities, sessions, sme_questions, tasks, workflow_events } from "@/lib/domain/schema";
import { declaredChange, storedHashes } from "@/lib/domain/event-chain";
import { recordEvent } from "@/lib/domain/events";
import { revokeKeysFor } from "@/lib/agent/keys";
import { lastSuperAdmin } from "@/lib/auth/accounts";
import { forgetConversations, replaceWords } from "@/lib/ask/store";
import { FEEDBACK_PICTURE_DIR } from "@/lib/feedback/notes";
import { CLOSED_STATES, DONE_STATES, states } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { FORMER_COLLEAGUE, FORMER_PREFIX, isErased } from "@/lib/shell/people";
import { swapColumn, type Swap } from "./words";

/**
 * Erasing a person, for a super admin, when someone asks to be forgotten. What they did
 * stays on the record under "Former colleague": their actor id becomes `former.<first 4 of their
 * person id>` in every column that holds actor ids, and their name, email, phone and old actor id
 * are replaced wherever the app kept them as text (event details, AI output, Ask), and Ask turn ids
 * filed elsewhere (`ask.<actor id>.<uuid>`) take the new id with the uuid kept, so a turn's events,
 * runs and kept calls still meet. Their own Ask conversations are deleted. Event rows are
 * rewritten in place, a declared change: the `person.erased` event lists every row it touched, so
 * the hash chain check can tell this from tampering. Answers and library text they wrote
 * stay; they are TSI's content. Refused while they still own open work, so nothing is orphaned.
 */


/** What an erased person's feedback notes and answers say instead of their words (D-239). */
export const ERASED_WORDS = "Erased with the person who wrote it.";

/**
 * Every column that can hold an actor id. Some hold person ids instead (RFP lead and owner, task
 * owners); an update that matches nothing costs nothing, and a column that holds either (a CRM
 * import writes a decision owner or its own actor) is covered. erase.test.ts scans the schema and
 * fails when a column with one of these endings is missing here.
 */
export const ACTOR_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["accounts", "actor_id"],
  ["accounts", "invited_by"],
  ["action_calls", "actor_id"],
  ["agent_hooks", "created_by"],
  ["agent_keys", "created_by"],
  ["agent_keys", "revoked_by"],
  ["agent_keys", "on_behalf_of"],
  ["agent_requests", "on_behalf_of"],
  ["agent_requests", "decided_by"],
  ["agent_routines", "created_by"],
  ["ai_runs", "spend_owner"],
  ["answer_comments", "author_id"],
  ["answer_comments", "resolved_by"],
  ["answer_comments", "for_person_id"],
  ["answer_outcome_marks", "marked_by"],
  ["ask_conversations", "actor_id"],
  ["ask_files", "actor_id"],
  ["ask_notes", "owner_id"],
  ["ask_notes", "created_by"],
  ["ask_notes", "edited_by"],
  ["ask_notes", "removed_by"],
  ["ask_turns", "actor_id"],
  ["ask_turn_flags", "actor_id"],
  ["ask_turn_flags", "labeled_by"],
  ["bid_decisions", "decision_owner_id"],
  ["buyer_questions", "asked_by"],
  ["buyer_questions", "sent_by"],
  ["buyer_questions", "answered_by"],
  ["content_item_versions", "actor_id"],
  ["content_items", "owner_id"],
  ["content_items", "approver_id"],
  ["debriefs", "recorded_by"],
  ["document_import_changes", "decided_by"],
  ["document_imports", "uploaded_by"],
  ["exhibit_ties", "tied_by"],
  ["exhibit_ties", "untied_by"],
  ["exhibit_versions", "added_by"],
  ["expert_file_reads", "uploaded_by"],
  ["expert_statements", "set_by"],
  ["word_pictures", "decided_by"],
  ["extracted_fields", "confirmed_by"],
  ["fact_requests", "requested_by"],
  ["fact_requests", "decided_by"],
  ["fact_stewardship", "owner_id"],
  ["fact_stewardship", "confirmed_by"],
  ["fact_values", "set_by"],
  ["feedback_notes", "actor_id"],
  ["feedback_notes", "status_by"],
  ["feedback_replies", "author_id"],
  ["insight_tables", "actor_id"],
  ["intake_events", "recommended_owner_id"],
  ["intake_events", "reviewed_by"],
  ["jev_cases", "labeled_by"],
  ["judge_labels", "labeled_by"],
  ["library_views", "created_by"],
  ["library_views", "archived_by"],
  ["onboarding", "actor_id"],
  ["outcome_records", "confirmed_by"],
  ["package_items", "captured_by"],
  ["package_items", "removed_by"],
  ["policy_values", "approved_by"],
  ["portal_checklists", "attested_by"],
  ["practice_rfps", "actor_id"],
  ["pre_decision_work_authorizations", "authorized_by"],
  ["pre_decision_work_authorizations", "escalation_owner_id"],
  ["project_milestones", "owner_id"],
  ["matrix_notes", "edited_by"],
  ["matrix_notes", "approved_by"],
  ["proposed_changes", "decided_by"],
  ["proposed_changes", "created_by"],
  ["required_artifacts", "provided_by"],
  ["rfp_exhibits", "added_by"],
  ["rfp_exhibits", "taken_off_by"],
  ["requirement_confirmations", "confirmed_by"],
  ["requirement_links", "confirmed_by"],
  ["requirement_links", "removed_by"],
  ["deliverables", "created_by"],
  ["deliverables", "updated_by"],
  ["outline_items", "created_by"],
  ["outline_items", "updated_by"],
  ["requirement_gates", "decided_by"],
  ["requirement_gates", "department_set_by"],
  ["requirements", "proposed_domain_owner_id"],
  ["requirements", "expert_set_by"],
  ["requirements", "destination_by"],
  ["requirements", "heading_level_by"],
  ["requirements", "sheet_mark_by"],
  ["requirements", "sheet_cost_by"],
  ["response_items", "edited_by"],
  ["response_items", "owner_approved_by"],
  ["review_requests", "requested_by"],
  ["review_requests", "revoked_by"],
  ["department_members", "added_by"],
  ["department_members", "removed_by"],
  ["department_asks", "sent_by"],
  ["department_asks", "closed_by"],
  ["expert_desks", "created_by"],
  ["expert_desks", "revoked_by"],
  ["expert_pages", "created_by"],
  ["expert_pages", "revoked_by"],
  ["expert_documents", "created_by"],
  ["expert_documents", "closed_by"],
  ["rfp_opportunities", "matrix_by"],
  ["rfp_opportunities", "opportunity_owner_id"],
  ["rfp_opportunities", "rfp_lead_id"],
  ["sme_questions", "dispatch_approved_by"],
  ["source_references", "captured_by"],
  ["submission_authorizations", "authorized_by"],
  ["submission_receipts", "submitted_by"],
  ["submission_receipts", "withdrawn_by"],
  ["support_tier_assignments", "assigned_by"],
  ["tasks", "owner_id"],
  ["tasks", "backup_owner_id"],
  ["triage_decision_packages", "required_decision_owner_id"],
  ["verification_ledger", "actor_id"],
  ["writer_words", "actor_id"],
  ["writer_words", "taken_back_by"],
];

/** Columns whose names end like an actor column but never hold one. */
export const NOT_ACTOR_COLUMNS: ReadonlyArray<readonly [table: string, column: string, why: string]> = [
  ["content_embeddings", "owner_id", "the content row an embedding belongs to"],
  ["domain_owners", "domain_owner_id", "the row's own id"],
  ["workflow_events", "actor_id", "rewritten separately, so each row it changes is listed on the erasure"],
];

/** Text the app kept that may carry a name, email, phone or actor id, outside Ask (store.ts) and events. */
const TEXT_COLUMNS: ReadonlyArray<{ table: string; key: string; column: string; json: boolean }> = [
  { table: "ai_runs", key: "ai_run_id", column: "output", json: true },
  { table: "ai_runs", key: "ai_run_id", column: "error", json: false },
  { table: "ai_runs", key: "ai_run_id", column: "correlation_id", json: false },
  // The prompt kept behind a run: the RFP's words and passages, and the task's instructions.
  { table: "prompts", key: "prompt_hash", column: "user", json: false },
  { table: "prompt_texts", key: "text_hash", column: "text", json: false },
  { table: "jobs", key: "job_id", column: "correlation_id", json: false },
  { table: "jobs", key: "job_id", column: "payload", json: true },
  { table: "proposed_changes", key: "proposed_change_id", column: "action_input", json: true },
  { table: "proposed_changes", key: "proposed_change_id", column: "provenance", json: true },
  { table: "proposed_changes", key: "proposed_change_id", column: "batch_id", json: false },
  { table: "proposed_changes", key: "proposed_change_id", column: "reason", json: false },
  { table: "proposed_changes", key: "proposed_change_id", column: "note", json: false },
  { table: "proposed_changes", key: "proposed_change_id", column: "preview", json: true },
  { table: "proposed_changes", key: "proposed_change_id", column: "authors", json: true },
  { table: "document_import_changes", key: "document_import_change_id", column: "authors", json: true },
  // A comment's author as named on it, how its resolve was recorded, and who replaced its words.
  { table: "answer_comments", key: "comment_id", column: "author_name", json: false },
  { table: "answer_comments", key: "comment_id", column: "resolved_note", json: false },
  { table: "answer_comments", key: "comment_id", column: "history", json: true },
  { table: "intake_events", key: "intake_event_id", column: "sender_name", json: false },
  { table: "intake_events", key: "intake_event_id", column: "sender_email", json: false },
  { table: "intake_events", key: "intake_event_id", column: "subject_line", json: false },
  // The AI's routing rationale names the owner it recommends.
  { table: "intake_events", key: "intake_event_id", column: "recommendation_rationale", json: false },
  // A writer's word (D-591) is a copy of what someone typed in Ask or into Revise, so it can name anyone.
  { table: "writer_words", key: "writer_word_id", column: "words", json: false },
];

/** The parts of an event that are text, and its correlation id (an Ask turn's id, or anything else naming them). */
const EVENT_COLUMNS: ReadonlyArray<{ column: string; json: boolean }> = [
  { column: "correlation_id", json: false },
  { column: "metadata", json: true },
  { column: "previous_state", json: false },
  { column: "new_state", json: false },
  { column: "reason", json: false },
];

export interface EraseBlocker {
  text: string;
  href: string | null;
}

export type EraseResult = { ok: true; message: string; placeholder: string } | { ok: false; message: string; blockers?: EraseBlocker[] };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const CLOSED = states(CLOSED_STATES);
const DONE = states(DONE_STATES);
const FINISHED_ENTRY: Array<"superseded" | "archived" | "rejected"> = ["superseded", "archived", "rejected"];

/** Open work that still names them, each with where to hand it over. Empty when they can be erased. */
export function eraseBlockers(db: Db, person_id: string, now: Date = new Date()): EraseBlocker[] {
  const actor = db.select({ a: accounts.actor_id }).from(accounts).where(eq(accounts.person_id, person_id)).get()?.a ?? null;
  const ids = actor ? [person_id, actor] : [person_id];
  const out: EraseBlocker[] = [];

  if (lastSuperAdmin(db, person_id)) out.push({ text: "They are the only super admin who can sign in. Make someone else a super admin first.", href: null });

  const rfps = db
    .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, lead: rfp_opportunities.rfp_lead_id, owner: rfp_opportunities.opportunity_owner_id, writers: rfp_opportunities.proposal_writer_ids })
    .from(rfp_opportunities)
    .where(and(notInArray(rfp_opportunities.lifecycle_state, CLOSED), notPractice(rfp_opportunities.rfp_id)))
    .all();
  const nameOf = new Map(rfps.map((r) => [r.id, r.name] as const));
  for (const r of rfps) {
    const roles = [ids.includes(r.lead ?? "") && "lead", ids.includes(r.owner ?? "") && "owner", r.writers.some((w) => ids.includes(w)) && "writer"].filter(Boolean);
    if (roles.length) out.push({ text: `${roles.join(" and ").replace(/^./, (c) => c.toUpperCase())} on ${r.name}`, href: `/rfps/${r.id}` });
  }

  const byRfp = (rows: Array<{ rfp: string | null }>) => {
    const n = new Map<string, number>();
    for (const r of rows) if (r.rfp && nameOf.has(r.rfp)) n.set(r.rfp, (n.get(r.rfp) ?? 0) + 1);
    return n;
  };

  const openTasks = db
    .select({ rfp: tasks.rfp_id })
    .from(tasks)
    .where(and(or(inArray(tasks.owner_id, ids), inArray(tasks.backup_owner_id, ids)), notInArray(tasks.status, ["complete", "cancelled"])))
    .all();
  for (const [rfp, n] of byRfp(openTasks)) out.push({ text: `${plural(n, "plan task")} on ${nameOf.get(rfp)}`, href: `/rfps/${rfp}/plan` });

  const questions = db
    .select({ rfp: requirements.rfp_id })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    .where(and(inArray(requirements.proposed_domain_owner_id, ids), eq(requirements.kind, "question"), notInArray(rfp_opportunities.lifecycle_state, DONE)))
    .all();
  for (const [rfp, n] of byRfp(questions)) out.push({ text: `${plural(n, "question")} they own on ${nameOf.get(rfp)}`, href: `/rfps/${rfp}/drafting` });

  // D-509: rows a person chose them as expert for, on open RFPs.
  const expertOn = db
    .select({ rfp: requirements.rfp_id })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    .where(and(eq(requirements.expert_person_id, person_id), notInArray(rfp_opportunities.lifecycle_state, DONE)))
    .all();
  for (const [rfp, n] of byRfp(expertOn)) out.push({ text: `${plural(n, "requirement")} they are the expert for on ${nameOf.get(rfp)}`, href: `/rfps/${rfp}/requirements` });

  const sme = db
    .select({ rfp: sme_questions.rfp_id })
    .from(sme_questions)
    .where(and(eq(sme_questions.sme_person_id, person_id), notInArray(sme_questions.status, ["answered", "withdrawn"])))
    .all();
  for (const [rfp, n] of byRfp(sme)) out.push({ text: `${plural(n, "expert question")} waiting on them on ${nameOf.get(rfp)}`, href: `/rfps/${rfp}/review` });

  const links = db
    .select({ rfp: review_requests.rfp_id })
    .from(review_requests)
    .where(and(eq(review_requests.reviewer_person_id, person_id), eq(review_requests.status, "open"), gt(review_requests.expires_at, now.toISOString())))
    .all();
  if (links.length) {
    const rfp = links.find((l) => l.rfp && nameOf.has(l.rfp))?.rfp ?? null;
    out.push({ text: `${plural(links.length, "review link")} sent to them and not answered yet`, href: rfp ? `/rfps/${rfp}/review` : null });
  }

  if (actor && db.select({ t: ask_turns.turn_id }).from(ask_turns).where(and(eq(ask_turns.actor_id, actor), eq(ask_turns.status, "running"))).get())
    out.push({ text: "Signet is still answering them. Try again once it finishes.", href: null });

  const areas = db.select({ n: sql<number>`count(*)` }).from(domain_owners).where(and(eq(domain_owners.person_id, person_id), isNull(domain_owners.effective_to))).get()?.n ?? 0;
  if (areas) out.push({ text: `${plural(areas, "subject area")} they cover. Mark them as left first.`, href: "/people" });

  const depts = membershipsOf(db, person_id);
  if (depts) out.push({ text: `${plural(depts, "department")} they are in. Remove them from ${depts === 1 ? "it" : "them"} first.`, href: "/people#departments-h" });

  const entries =
    db
      .select({ n: sql<number>`count(*)` })
      .from(content_items)
      .where(and(or(inArray(content_items.owner_id, ids), inArray(content_items.approver_id, ids)), notInArray(content_items.trust_status, FINISHED_ENTRY)))
      .get()?.n ?? 0;
  if (entries) out.push({ text: `${plural(entries, "library entry", "library entries")} they own`, href: "/content/owners" });

  const facts =
    db
      .select({ n: sql<number>`count(*)` })
      .from(fact_stewardship)
      .where(or(eq(fact_stewardship.owner_id, person_id), eq(fact_stewardship.backup_id, person_id)))
      .get()?.n ?? 0;
  if (facts) out.push({ text: `${plural(facts, "fact")} they keep up to date`, href: "/content/facts" });

  return out;
}

/** `former.<first 4 of the person id>`, longer only when another former colleague already has it. */
function formerId(db: Db | Tx, person_id: string): { actor: string; suffix: string } {
  const hex = person_id.replace(/[^a-z0-9]/gi, "").toLowerCase();
  for (let n = 4; n <= hex.length; n += 2) {
    const suffix = hex.slice(0, n);
    const actor = `${FORMER_PREFIX}${suffix}`;
    const taken =
      db.select({ a: accounts.actor_id }).from(accounts).where(eq(accounts.actor_id, actor)).get() ||
      db.select({ p: people.person_id }).from(people).where(and(eq(people.name, `${FORMER_COLLEAGUE} ${suffix}`), ne(people.person_id, person_id))).get();
    if (!taken) return { actor, suffix };
  }
  return { actor: `${FORMER_PREFIX}${hex}`, suffix: hex };
}


export function erasePerson(
  db: Db,
  input: { person_id: string; actor_id: string; confirm: string },
  now: Date = new Date(),
  /** Where library files live. Null leaves files alone (tests, copies of the database). */
  libraryDir: string | null = path.join(process.cwd(), "data", "library"),
  /** Where feedback pictures live. Null leaves them alone. */
  feedbackDir: string | null = FEEDBACK_PICTURE_DIR,
): EraseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  if (isErased(p)) return { ok: false, message: "They are already erased." };
  if (input.confirm.trim().toLowerCase() !== p.name.trim().toLowerCase()) return { ok: false, message: `Type ${p.name} exactly as it shows to confirm.` };
  const account = db.select().from(accounts).where(eq(accounts.person_id, p.person_id)).get() ?? null;
  if (account?.actor_id === input.actor_id) return { ok: false, message: "You cannot erase yourself. Ask another super admin." };

  const blockers = eraseBlockers(db, p.person_id, now);
  if (blockers.length) return { ok: false, message: `${p.name} still has open work. Hand it over first.`, blockers };

  // Rewriting an id the app itself also writes as would hide the app's own record under theirs.
  // D-447: this keeps reading the stored word on purpose. Erase cannot be undone, and the proposals once
  // stored as system under a person's id (the ones no press started) are Signet's: rewriting them under
  // `former.` would make them a person's. The writer now gives every new row the rule's word, so no new
  // row can trip this. To erase Nikki or Joana, exempt only the press-proven rows by event_id, and ask Connor.
  if (account) {
    const shared = db
      .select({ n: sql<number>`count(*)` })
      .from(workflow_events)
      .where(and(eq(workflow_events.actor_id, account.actor_id), ne(workflow_events.actor_type, "user")))
      .get()?.n;
    if (shared) return { ok: false, message: `Their sign-in id, ${account.actor_id}, is also one the app records its own work under, so it cannot be erased here.` };
  }

  // Resumes and bios about them are personal data, not TSI's content: they go, with their versions,
  // vectors and search rows, matched by name as the People shelf matches them (D-097).
  const papers = libraryDocuments(db)
    .filter((d) => (d.doc_type === "resume" || d.doc_type === "bio") && d.person && sameName(d.person, p.name))
    .map((d) => d.content_item_id);
  // A re-import of the same export would bring them back: the erasure keeps a digest of each export row (reapplyLibraryDeletes).
  const library_deletes = papers.length
    ? db
        .select({ origin: content_items.origin, ref: content_items.origin_ref })
        .from(content_items)
        .where(inArray(content_items.content_item_id, papers))
        .all()
        .filter((r): r is { origin: string; ref: string } => !!r.ref)
        .map((r) => ({ origin: r.origin, ref_sha256: refDigest(r.ref) }))
    : [];

  let files: Array<{ stored: string }> = [];
  let pictures: string[] = [];
  const placeholder = db.transaction((tx) => {
    // The outer handle: library delete reads its search index through the connection, and on one connection its own transaction nests as a savepoint of this one.
    files = eraseEntries(db, papers);
    // The Inbox's stored matches hold entries' words, which can name the person.
    clearHeldMatches(db);
    const { actor: former, suffix } = formerId(tx, p.person_id);
    const placeholder = `${FORMER_COLLEAGUE} ${suffix}`;
    const swaps: Swap[] = [
      { from: p.name, to: placeholder, kind: "name" },
      ...(p.email ? [{ from: p.email, to: placeholder, kind: "email" as const }] : []),
      ...(p.phone ? [{ from: p.phone, to: placeholder, kind: "phone" as const }] : []),
      ...(account ? [{ from: account.actor_id, to: former, kind: "id" as const }, { from: `ask.${account.actor_id}`, to: `ask.${former}`, kind: "ask" as const }] : []),
    ];
    // An agent key acting for them is named by whoever made it, often after them ("maya-laptop").
    const keys = account ? tx.select({ id: agent_keys.key_id, name: agent_keys.name }).from(agent_keys).where(eq(agent_keys.on_behalf_of, account.actor_id)).all() : [];
    keys.forEach((k, i) => {
      const renamed = `former-${suffix}-key-${i + 1}`;
      tx.update(agent_keys).set({ name: renamed }).where(eq(agent_keys.key_id, k.id)).run();
      swaps.push({ from: k.name, to: renamed, kind: "id" });
    });

    // Their access ends first: no key acts for them, no browser stays signed in, no digest stays.
    if (account) {
      revokeKeysFor(tx, account.actor_id, input.actor_id, "erased", now);
      tx.delete(sessions).where(eq(sessions.person_id, p.person_id)).run();
      tx.delete(insight_tables).where(eq(insight_tables.actor_id, account.actor_id)).run();
      // Their own notes for Ask are read by nobody else (D-215); notes they kept for the team stay, under their new name.
      tx.delete(ask_notes).where(and(eq(ask_notes.scope, "mine"), eq(ask_notes.owner_id, account.actor_id))).run();
      // D-239: their feedback is their own words and pictures of their screen, not TSI's content: the words and pictures go, the notes stay as a count.
      pictures = tx
        .select({ sha: feedback_notes.picture_sha256 })
        .from(feedback_notes)
        .where(and(eq(feedback_notes.actor_id, account.actor_id), isNotNull(feedback_notes.picture_sha256)))
        .all()
        .map((r) => r.sha!);
      tx.update(feedback_notes).set({ body: ERASED_WORDS, page_title: null, picture_sha256: null }).where(eq(feedback_notes.actor_id, account.actor_id)).run();
      tx.update(feedback_replies).set({ body: ERASED_WORDS }).where(eq(feedback_replies.author_id, account.actor_id)).run();
      tx.update(accounts)
        .set({ turned_off_at: account.turned_off_at ?? now.toISOString(), password_hash: null, password_set_at: null, invite_hash: null, invite_expires_at: null })
        .where(eq(accounts.person_id, p.person_id))
        .run();
    }

    // Events: the words in each, then the actor on each. Every row changed is listed on the erasure.
    // A declared change: the append-only triggers allow it only while the flag is held.
    const touched = new Set<number>();
    declaredChange(tx, "person_erase", () => {
      for (const c of EVENT_COLUMNS) for (const k of swapColumn(tx, { table: "workflow_events", key: "sequence", column: c.column, json: c.json }, swaps)) touched.add(Number(k));
      if (account) {
        for (const r of tx.select({ s: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.actor_id, account.actor_id)).all()) touched.add(r.s);
        tx.update(workflow_events).set({ actor_id: former }).where(eq(workflow_events.actor_id, account.actor_id)).run();
      }
    });
    if (account) {
      for (const [table, column] of ACTOR_COLUMNS) tx.run(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${former} where ${sql.identifier(column)} = ${account.actor_id}`);
    }

    let text = 0;
    for (const t of TEXT_COLUMNS) text += swapColumn(tx, t, swaps).length;
    const forgotten = forgetConversations(tx, p.person_id);
    const ask = replaceWords(tx, swaps, now);

    tx.update(people)
      .set({ name: placeholder, email: null, phone: null, department: null, title: null, rfp_responsibility: null, away_until: null, time_zone: null })
      .where(eq(people.person_id, p.person_id))
      .run();
    // D-273: no link of theirs opens again, the person's own or an older one for an RFP.
    for (const t of [expert_pages, expert_desks])
      tx.update(t).set({ status: "revoked", revoked_by: input.actor_id, revoked_at: now.toISOString() }).where(and(eq(t.person_id, p.person_id), eq(t.status, "open"))).run();
    // D-341: and Signet keeps no copy of any of their links.
    tx.update(expert_pages).set({ token_sealed: null }).where(eq(expert_pages.person_id, p.person_id)).run();

    recordEvent(tx, {
      correlation_id: `erase-${p.person_id}`,
      rfp_id: null,
      actor_type: "user",
      actor_id: input.actor_id,
      event_type: "person.erased",
      previous_state: null,
      new_state: "erased",
      related_object_type: "person",
      related_object_id: p.person_id,
      metadata: {
        placeholder,
        // The chain check accepts a changed row only when an erasure lists it with the hash it keeps.
        touched: storedHashes(tx, [...touched]),
        resumes_and_bios_removed: papers.length,
        library_deletes,
        replaced: { events: touched.size, text, ask_conversations_removed: forgotten, ask_titles: ask.titles, ask_parts: ask.parts, ask_turns: ask.turns, ask_calls: ask.calls, ask_ended: ask.ended },
      },
    });
    return placeholder;
  });

  removeFiles(files, libraryDir);
  // A picture is stored once by its hash: it goes unless someone else's note sent the same one.
  if (feedbackDir)
    for (const sha of new Set(pictures))
      if (!db.select({ id: feedback_notes.note_id }).from(feedback_notes).where(eq(feedback_notes.picture_sha256, sha)).get()) fs.rmSync(path.join(feedbackDir, `${sha}.webp`), { force: true });
  return { ok: true, message: `Erased. What they did now shows as ${placeholder}.`, placeholder };
}
