import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY, definitions } from "@/lib/actions/registry";
import { activityView } from "@/lib/activity/activity-view";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { linkMatrixRow } from "@/lib/export/matrix";
import { coverRows } from "@/lib/response/cover";
import { assignTaskOwner } from "@/lib/decide/kickoff";
import { editTask } from "@/lib/decide/plan-edits";
import { HAND_TASK_TYPE } from "@/lib/decide/plan-edits";
import { doneToday } from "@/lib/today/acts";
import { createReviewRequest } from "@/lib/review/review-links";
import { READ_EVENT } from "@/lib/rfp/addendum-answers";
import { openSuggestions } from "@/lib/rfp/buyer-suggestions";
import { readySections, sectionStates } from "@/lib/write/sections";
import { corrections, roundOf } from "@/lib/ingest/corrections";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { diff, snapshot } from "./eval/run";
import { endTurn, openConversation, startTurn } from "./store";
import { failedWrote, stillWriting, undoTurn, undoViews, writingTurns } from "./undo";
import { reverserOf } from "@/lib/actions/reversers";
import { answerName } from "@/lib/write/answer-name";
import { readView } from "./views";
import { RESTRICTED_REASONS } from "@/lib/library/restricted";
import { contentHash } from "@/lib/text/hash";

// Undo this turn. Ask acts here (ASK_ACTS on top of ASK and CSP=enforce); each undo runs with the switch off.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

// Pinned clock: the fixture dates below are fixed days, and the acts check them against today.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-04T15:00:00.000Z") });
});
afterEach(() => vi.useRealTimers());

const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;

/**
 * An RFP in drafting with a plan (a planned task, a hand-added one, a milestone), a Document with two
 * sections, two questions under them nothing hangs off yet, and three forms: one the library has a
 * file for, one for key personnel's resumes, and a W-9.
 */
function setup(state: "drafting" | "won_closed" = "drafting") {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joana", name: "Joana Neal" },
      { person_id: "p-neil", name: "Neil Brooks" },
      { person_id: "p-walt", name: "Walt Okafor" },
    ])
    .run();
  // A fact added in the app, which Joana keeps, checked yearly.
  db.insert(S.facts_registry).values({ fact_id: "app-uptime", label: "Uptime", value_text: "99.9%", source: "app", governance: "verified", as_of: "2026-06-30" }).run();
  db.insert(S.fact_stewardship).values({ fact_id: "app-uptime", owner_id: "p-joana", review_every_days: 365, updated_at: "2026-07-01T00:00:00.000Z" }).run();
  // Neil and Joana write, so Ask's assign acts can give him questions (D-302).
  db.insert(S.accounts).values([{ person_id: "p-neil", actor_id: "neil.brooks", role: "writer" }, { person_id: "p-joana", actor_id: "joana.neal", role: "writer" }]).run();
  // A subject area Neil owns, with no backup yet.
  db.insert(S.domain_owners).values({ person_id: "p-neil", domain: "claims", subdomain: "Medical billing", role_type: "primary" }).run();
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({
      rfp_name: "WR Berkley RFP",
      issuer_name: "WR Berkley",
      lifecycle_state: state,
      submission_deadline: "2026-10-30T22:00:00.000Z",
      submission_timezone: "America/Chicago",
      opportunity_owner_id: "nikki.parker",
      rfp_lead_id: "nikki.parker",
      proposal_writer_ids: ["joana.neal"],
    })
    .returning()
    .get();
  const rfp_id = rfp.rfp_id;
  const planned = db
    .insert(S.tasks)
    .values({ rfp_id, task_type: "draft_responses", title: "Draft security answers", owner_role: "proposal_writer", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-22T00:00:00.000Z", ai_run_id: "run-plan" })
    .returning()
    .get();
  const hand = db
    .insert(S.tasks)
    .values({ rfp_id, task_type: HAND_TASK_TYPE, title: "Call the buyer", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-16T00:00:00.000Z", dependency_task_ids: [planned.task_id] })
    .returning()
    .get();
  const milestone = db
    .insert(S.project_milestones)
    .values({ rfp_id, milestone_type: "internal_review", title: "Red team review", planned_at: "2026-10-26T00:00:00.000Z", owner_role: "rfp_lead", ai_run_id: "run-plan" })
    .returning()
    .get();
  const row = (ordinal: number, text: string, kind: "question" | "heading", label: string) =>
    db
      .insert(S.requirements)
      .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: kind === "heading" ? 1 : null, source_label: label })
      .returning()
      .get();
  const scope = row(0, "Scope of services", "heading", "3.3");
  const a = row(1, "Describe collections.", "question", "3.3.1");
  const pricing = row(2, "Pricing", "heading", "4");
  const c = row(3, "Give your fees.", "question", "4.1");
  for (const q of [a, c]) db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "TSI has served carriers since 1970.", status: "drafted" }).run();
  const references = row(4, "Name three references.", "question", "4.2");
  const phones = row(5, "Give each reference's phone number.", "question", "4.3");
  const form = (name: string) => db.insert(S.required_artifacts).values({ rfp_id, name }).returning().get();
  const coi = form("Certificate of Insurance");
  const resumes = form("Resumes of key personnel");
  const w9 = form("W-9");
  const file = (title: string, metadata: Record<string, unknown>) =>
    db
      .insert(S.content_items)
      .values({ title, content_type: "attachment", content_text_or_reference: title, content_hash: title, trust_status: "approved_trusted", origin: "document_library", metadata: { entity: "TSI", superseded_by: null, ...metadata } })
      .returning()
      .get();
  const coiFile = file("COI - TSI - exp 2027-03-31", { doc_type: "insurance_certificate", valid_through: "2027-03-31" });
  const neilsResume = file("Neil Brooks - Resume - TSI - 2026", { doc_type: "resume", doc_type_label: "Resume", person: "Neil Brooks", year: 2026 });
  return { db, rfp_id, planned, hand, milestone, scope, pricing, collections: a, references, phones, coi, resumes, w9, coiFile, neilsResume };
}

type Setup = ReturnType<typeof setup>;

/** A finished turn of Joana's, and Joana as Ask acting on it. */
function turnOf(db: Db, rfp_id: string): { turn_id: string; asAsk: Principal } {
  const base: Principal = { ...JOANA, via: "ask", correlation_id: "ask.joana.neal" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Plan" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Fix the plan." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

/** Joana at the panel's Undo button: the endpoint's principal. */
const atButton = (role: Principal["role"] = "writer"): Principal => ({ ...JOANA, role, via: "button", correlation_id: "undo-1" });

const run = async (db: Db, name: keyof typeof REGISTRY, principal: Principal, input: unknown, gateway?: ReturnType<typeof createExtractStubGateway>) => {
  const result = await runAction(REGISTRY[name] as unknown as ActionDef, principal, input, { db, ...(gateway && { gateway }) });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
};

/** Every row outside Ask's own records and the event log, which only grows. */
function rows(db: Db) {
  const snap = snapshot(db);
  snap.delete("workflow_events");
  return snap;
}

/** What the pages the acts touch show Joana, read through their own loaders, and any a case adds. Activity is left out: it shows the undo. */
async function pages(db: Db, rfp_id: string, more: readonly string[] = []) {
  const reader: Principal = { ...JOANA, via: "ask", correlation_id: "read" };
  const out: Record<string, unknown> = {};
  for (const path of [`/rfps/${rfp_id}`, `/rfps/${rfp_id}/plan`, `/rfps/${rfp_id}/drafting`, `/rfps/${rfp_id}/drafting/document`, `/rfps/${rfp_id}/requirements`, `/rfps/${rfp_id}/requirements?filter=artifacts`, "/today", ...more]) {
    const read = await readView(db, reader, path);
    expect(read, path).toMatchObject({ ok: true });
    out[path] = (read as { data: unknown }).data;
  }
  return { ...out, sections: [...sectionStates(db, rfp_id)], ready: [...readySections(db, rfp_id).keys()], done: doneToday(db, JOANA.actor_id) };
}

const events = (db: Db) => db.select().from(S.workflow_events).all();

/** Neil, by hand on the page. */
const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "b-1" };

/**
 * One case per act Undo this turn reverses: what the act is given, and anything that has to stand
 * before it (a section has to be ready before it is reopened). Every act with `undo: "reversed"` has
 * one; the guard below fails when a new one doesn't. `changes` is how many records one run changes,
 * when it is more than one: a join changes the row joined into and the row joined. `role` is Joana's
 * for an act only a super admin takes, and `pages` the pages beyond the RFP's that show the change.
 */
/**
 * Two library entries in review, unowned, tagged information security, with the tagging pass's
 * suggestions waiting, and Neil on the expert map for their subject.
 */
async function libraryEntries(s: Setup) {
  const entry = (content_item_id: string, title: string, body: string) =>
    s.db
      .insert(S.content_items)
      .values({
        content_item_id,
        title,
        content_type: "narrative",
        content_text_or_reference: body,
        content_hash: contentHash(title, body),
        trust_status: "review_needed",
        origin: "rfp_library",
        domain_tags: ["information_security"],
        metadata: { subject: "Information security: policies", enrichment: { topic_suggestion: { value: "finance" }, lob_suggestion: { value: "ARM" } } },
      })
      .run();
  entry("ci-policy", "Describe your information security policy.", "TSI keeps a written information security policy, reviewed every year.");
  entry("ci-access", "How is access reviewed?", "Access is reviewed every quarter by each system's owner.");
  s.db.insert(S.domain_owners).values({ person_id: "p-neil", domain: "information_security", subdomain: "Information security: policies", role_type: "primary", line_of_business: null }).run();
}
const LIBRARY_PAGES = () => ["/content", "/content/ci-policy", "/content/owners", "/content/review"];
/** D-211: a comment on 3.3.1's whole answer, by hand, and the newest thread's id. */
const commentBy = (who: Principal, body = "Is 1970 right?") => async (s: Setup) => run(s.db, "comment_add", who, { rfp_id: s.rfp_id, requirement_id: s.collections.requirement_id, body });
const newestComment = (s: Setup) => s.db.select().from(S.answer_comments).all().at(-1)!.comment_id;
const JOANA_HERE: Principal = { ...JOANA, via: "button", correlation_id: "b-2" };
/** D-637: two sections, Uptime in the first. */
const factSections = async (s: Setup) => {
  await run(s.db, "fact_section_add", JOANA_HERE, { name: "Headcount" });
  await run(s.db, "fact_section_add", JOANA_HERE, { name: "Locations" });
  await run(s.db, "fact_section_place", JOANA_HERE, { fact_ids: ["app-uptime"], section: "Headcount" });
};
const library = (input: Record<string, unknown>, more: { changes?: number } = {}) => ({ before: libraryEntries, input: () => input, pages: LIBRARY_PAGES, ...more });

const CASES: Record<
  string,
  { before?: (s: Setup, asAsk: Principal) => Promise<void>; input: (s: Setup) => Record<string, unknown>; changes?: number; role?: Principal["role"]; pages?: (s: Setup) => string[]; gateway?: () => ReturnType<typeof createExtractStubGateway> }
> = {
  plan_assign_task: { input: (s) => ({ rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" }) },
  // D-591: another writer took back a writer's word by hand, earlier: undoing Ask's put back marks it taken back by them again, at the same time.
  writer_word_set_standing: {
    before: async (s) => {
      const word = s.db.insert(S.writer_words).values({ writer_word_id: "w-1", rfp_id: s.rfp_id, requirement_id: s.collections.requirement_id, actor_id: "wren.okafor", words: "TSI reports every month.", via: "ask" }).returning().get();
      await run(s.db, "writer_word_set_standing", { person_id: "p-wren", actor_id: "wren.okafor", role: "writer", via: "button", correlation_id: "b-1" }, { rfp_id: s.rfp_id, word_id: word.writer_word_id, taken_back: true });
    },
    input: (s) => ({ rfp_id: s.rfp_id, word_id: "writer_word_w-1", taken_back: false }),
  },
  plan_set_task_status: { input: (s) => ({ rfp_id: s.rfp_id, task_id: s.planned.task_id, status: "complete" }) },
  plan_add_task: { input: (s) => ({ rfp_id: s.rfp_id, title: "Send the questions", due: "2026-10-20" }) },
  // A due date before the start brings the start back with it, so both come back.
  plan_edit_task: { input: (s) => ({ rfp_id: s.rfp_id, task_id: s.planned.task_id, title: "Draft the security section", due: "2026-10-10" }) },
  plan_remove_task: { input: (s) => ({ rfp_id: s.rfp_id, task_id: s.hand.task_id }) },
  plan_edit_milestone: { input: (s) => ({ rfp_id: s.rfp_id, milestone_id: s.milestone.milestone_id, title: "Pink team review", date: "2026-10-24" }) },
  plan_set_milestone_status: { input: (s) => ({ rfp_id: s.rfp_id, milestone_id: s.milestone.milestone_id, status: "complete" }) },
  section_mark_ready: { input: (s) => ({ rfp_id: s.rfp_id, section_id: s.scope.requirement_id }) },
  // Neil marked it ready by hand, earlier: undoing Ask's reopen puts his mark back, versions and all.
  section_reopen: {
    before: async (s) => run(s.db, "section_mark_ready", { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "b-1" }, { rfp_id: s.rfp_id, section_id: s.scope.requirement_id }),
    input: (s) => ({ rfp_id: s.rfp_id, section_id: s.scope.requirement_id, reason: "Add the 2025 figures." }),
  },
  // Requirements. A new row in the middle moves the rows below it down a place, and back.
  requirement_add: { input: (s) => ({ rfp_id: s.rfp_id, after: s.references.requirement_id, text: "Describe your disaster recovery.", label: "4.2.1", mandatory_level: "mandatory", kind: "question", heading_level: null }) },
  // D-349: a cover line the read left off as a header, put on the list, and off it again.
  requirement_add_passage: {
    before: async (s) => {
      const file = s.db.insert(S.package_items).values({ rfp_id: s.rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "joana.neal", storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
      s.db.insert(S.document_passages).values({ passage_id: "p-cover", package_item_id: file, rfp_id: s.rfp_id, ordinal: 0, shape: "paragraph", text: "WR Berkley Request for Proposal", page: 1, locator: "page 1", anchor: [], style: {}, char_count: 31 }).run();
      s.db.insert(S.requirement_reads).values({ rfp_id: s.rfp_id, package_item_id: file, correlation_id: "read-1", passage_count: 1, accounted: 1, furniture_ids: ["p-cover"], complete: true }).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, passage_id: "p-cover" }),
  },
  requirement_edit: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, text: "Name three client references.", label: "4.2", mandatory_level: "scored", kind: "question", heading_level: null }) },
  answer_field_off: {
    before: async (s) => {
      s.db.update(S.requirements).set({ answer_slot: { sheet: "References", cell: "B4", label: "REFERENCE #1", fields: [{ cell: "C4", label: "REFERENCE #2" }, { cell: "D4", label: "REFERENCE #3" }] } }).where(eq(S.requirements.requirement_id, s.references.requirement_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, cell: "D4" }),
  },
  // D-563: a field set on a pressed card saves the answer's next version, which Undo withdraws; the answer before is the answer again.
  answer_field_set: {
    before: async (s) => {
      s.db.update(S.requirements).set({ answer_slot: { sheet: "Pricing", cell: "B4", label: "COMMENT", fields: [{ cell: "C4", label: "Fee Structure & Rate" }] } }).where(eq(S.requirements.requirement_id, s.collections.requirement_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.collections.requirement_id, version: 1, cell: "C4", value: "18% of what we collect" }),
  },
  requirement_set_kinds: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.pricing.requirement_id], kind: "heading", heading_level: 2 }) },
  requirement_set_kinds_each: {
    input: (s) => ({ rfp_id: s.rfp_id, marks: [{ kind: "boilerplate", requirement_ids: [s.pricing.requirement_id] }, { kind: "instruction", requirement_ids: [s.phones.requirement_id] }] }),
    changes: 2,
  },
  requirement_set_categories: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], category: "insurance" }), changes: 2 },
  requirement_set_levels: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], mandatory_level: "requested" }), changes: 2 },
  requirement_remove: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.phones.requirement_id }) },
  // D-352: Neil removed it by hand, earlier: undoing Ask's put back removes it again, under Neil's removal.
  requirement_restore: {
    before: async (s) => run(s.db, "requirement_remove", NEIL, { rfp_id: s.rfp_id, requirement_id: s.phones.requirement_id }),
    input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.phones.requirement_id }),
  },
  requirement_join_next: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, next_id: s.phones.requirement_id }), changes: 2 },
  requirement_join: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id] }), changes: 2 },
  requirement_move: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], under: s.scope.requirement_id }) },
  requirement_split: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, second_starts: "three references.", first_kind: "heading", first_level: 2, second_kind: "question", second_level: null }), changes: 2 },
  artifact_add: { input: (s) => ({ rfp_id: s.rfp_id, name: "Signed addenda" }) },
  // The row comes back as it was, id and all.
  artifact_remove: { input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.w9.required_artifact_id }) },
  artifact_attach_file: { input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, content_item_id: s.coiFile.content_item_id }) },
  // Neil attached the library's file by hand, earlier: undoing Ask's clear puts his file back, under his name.
  artifact_clear: {
    before: async (s) => run(s.db, "artifact_attach_file", NEIL, { rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, content_item_id: s.coiFile.content_item_id }),
    input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id }),
  },
  artifact_attach_people: { input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.resumes.required_artifact_id, content_item_ids: [s.neilsResume.content_item_id] }) },
  // D-210: a form renamed and made due only if comes back as it was, unsorted; a repeat separated folds back in.
  plan_edit_form: { input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.w9.required_artifact_id, name: "Form W-9", timing: "only_if", condition: "if paid by cheque" }), pages: (s) => [`/rfps/${s.rfp_id}/plan`] },
  // D-250: an exhibit set to upload goes back to the suggestion.
  exhibit_place_set: {
    before: async (s) => {
      s.db.update(S.required_artifacts).set({ kind: "document", timing: "with_bid" }).where(eq(S.required_artifacts.required_artifact_id, s.coi.required_artifact_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, goes_in: "upload" }),
    pages: (s) => [`/rfps/${s.rfp_id}/plan`],
  },
  // D-419: an exhibit's chosen file goes back to none.
  artifact_choose_file: {
    before: async (s) => {
      s.db.update(S.required_artifacts).set({ kind: "document", timing: "with_bid" }).where(eq(S.required_artifacts.required_artifact_id, s.coi.required_artifact_id)).run();
      s.db.insert(S.rfp_exhibits).values({ exhibit_id: "ex-coi", rfp_id: s.rfp_id, version_id: "v-coi", added_by: "neil.walsh" }).run();
      s.db.insert(S.exhibit_versions).values({ version_id: "v-coi", exhibit_id: "ex-coi", n: 1, name: "COI 2027.pdf", ext: ".pdf", mime: "application/pdf", size_bytes: 10, sha256: "x", stored_path: "/nowhere/coi.pdf", how: "upload", added_by: "neil.walsh" }).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, exhibit_id: "ex-coi" }),
    pages: (s) => [`/rfps/${s.rfp_id}/plan`],
  },
  plan_unmerge_form: {
    before: async (s) => {
      s.db.update(S.required_artifacts).set({ merged_into: s.coi.required_artifact_id }).where(eq(S.required_artifacts.required_artifact_id, s.w9.required_artifact_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.w9.required_artifact_id }),
    pages: (s) => [`/rfps/${s.rfp_id}/plan`],
  },
  // Drafting: the notes, and question owners, one or a group. Every question is without an owner here.
  drafting_notes_save: { input: (s) => ({ rfp_id: s.rfp_id, notes: "Call the client the carrier throughout." }) },
  drafting_speed_set: { input: (s) => ({ rfp_id: s.rfp_id, speed: "full" }) },
  owner_assign: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, owner_id: "p-neil", reason: null }) },
  // Two rows to one person, and both back.
  owner_assign_rows: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], owner_id: "p-neil", reason: null }), changes: 2 },
  // D-509: the expert of two rows, one event each; Undo puts each back to no choice.
  requirement_expert_set: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], person_id: "p-neil" }), changes: 2 },
  // D-523: two rows ticked, one event each; Undo takes both ticks off.
  requirement_check: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], checked: true }), changes: 2, pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  owner_assign_scope: { input: (s) => ({ rfp_id: s.rfp_id, group: "unassigned", owner_id: "p-neil", reason: "Neil has the security section." }), changes: 4 },
  // Draft › Proposal and the registry. The details come back to the defaults; Joana's fact to her, yearly, its last change and all.
  proposal_save_choices: { input: (s) => ({ rfp_id: s.rfp_id, answers: "approved", fields: { buyer_name: "Dana Ruiz", salutation: "Ms. Ruiz" } }), pages: (s) => [`/rfps/${s.rfp_id}/drafting/proposal`] },
  set_document_format: { input: (s) => ({ rfp_id: s.rfp_id, font: "Arial", size_pt: 12 }), pages: (s) => [`/rfps/${s.rfp_id}/drafting/proposal`] },
  fact_set_owner: {
    input: () => ({ fact_id: "app-uptime", owner_id: "p-walt", backup_id: "p-neil", review_every_days: 90 }),
    pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`],
  },
  // D-554: the writer who keeps the fact up to date comes off again.
  fact_set_writer: {
    input: () => ({ fact_id: "app-uptime", writer_id: "p-neil" }),
    pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`],
  },
  // D-637: fact sections. A new one goes again; a renamed, moved or removed one comes back as it was, with its facts; moved facts go back.
  fact_section_add: { input: () => ({ name: "Headcount" }), pages: () => ["/content/facts"] },
  fact_section_rename: { before: factSections, input: () => ({ section: "Headcount", name: "People" }), pages: () => ["/content/facts"] },
  fact_section_reorder: { before: factSections, input: () => ({ section: "Locations", position: 1 }), pages: () => ["/content/facts"] },
  fact_section_remove: { before: factSections, input: () => ({ section: "Headcount" }), pages: () => ["/content/facts"] },
  fact_section_place: { before: factSections, input: () => ({ fact_ids: ["app-uptime"], section: "Locations" }), pages: () => ["/content/facts"] },
  // D-211: comments, as the person. A new one comes off; Neil's thread gets Ask's reply, resolve or reopen; Joana's own words change or go, and come back.
  comment_add: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.collections.requirement_id, response_item_id: null, quote: null, body: "Neil, is 1970 right?", for_person_id: "p-neil" }) },
  comment_reply: { before: commentBy(NEIL), input: (s) => ({ rfp_id: s.rfp_id, thread_id: newestComment(s), body: "It is: the charter says so." }) },
  comment_edit: { before: commentBy(JOANA_HERE), input: (s) => ({ rfp_id: s.rfp_id, comment_id: newestComment(s), body: "Is 1970 the right year?" }) },
  comment_resolve: { before: commentBy(NEIL), input: (s) => ({ rfp_id: s.rfp_id, thread_id: newestComment(s) }) },
  comment_reopen: {
    before: async (s) => {
      await commentBy(NEIL)(s);
      await run(s.db, "comment_resolve", NEIL, { rfp_id: s.rfp_id, thread_id: newestComment(s) });
    },
    input: (s) => ({ rfp_id: s.rfp_id, thread_id: newestComment(s) }),
  },
  comment_withdraw: { before: commentBy(JOANA_HERE), input: (s) => ({ rfp_id: s.rfp_id, comment_id: newestComment(s) }) },
  // Review and Q&A. Neil's expert question waits on him with its open link; the date and the link's date come back.
  sme_question_due_set: {
    before: async (s) => expertQuestion(s),
    input: (s) => ({ rfp_id: s.rfp_id, sme_question_id: SMEQ, due: "2027-03-15" }),
    pages: (s) => [`/rfps/${s.rfp_id}/review`],
  },
  // D-210: Neil's expert question gets its earlier words back.
  // D-270: a document sent to Neil, closed while his question waits; reopening puts the question and its link back.
  expert_document_close: {
    before: async (s) => expertDocument(s),
    input: (s) => ({ rfp_id: s.rfp_id, expert_document_id: DOC }),
  },
  // D-412: the W-9, linked and out with Neil, taken back; reopening puts the send and its link back.
  form_take_back: {
    before: async (s) => formOut(s),
    input: (s) => ({ rfp_id: s.rfp_id, required_artifact_id: s.w9.required_artifact_id }),
  },
  sme_question_edit: {
    before: async (s) => expertQuestion(s),
    input: (s) => ({ rfp_id: s.rfp_id, sme_question_id: SMEQ, subject: "Claims volumes", body: "How many claims a month did the 2025 pilot handle?" }),
    pages: (s) => [`/rfps/${s.rfp_id}/review`],
  },
  // A question for the buyer Ask adds comes off; one Neil drafted gets his words back, or comes back from dropped, times and all.
  // D-194 3e: a fact proposed on an unmet certification gate; the request goes again, unanswered.
  fact_propose: {
    before: async (s) => {
      s.db.insert(S.requirement_gates).values({ gate_id: "g-soc2", rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, gate_category: "certification", system_classification: "unresolved", system_rationale: "No registry fact covers SOC 2.", confidence: 0.6 }).run();
      // D-578: held evidence is read from the row's category.
      s.db.update(S.requirements).set({ category: "certification" }).where(eq(S.requirements.requirement_id, s.references.requirement_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, gate_id: "g-soc2", statement: "TSI holds a current SOC 2 Type II report.", holder: "tsi", said_by: "Barb, on a call Oct 9" }),
    pages: (s) => [`/rfps/${s.rfp_id}/requirements`, "/content/facts"],
  },
  // D-209: a gate Ask made comes off; one a person made and Ask took off comes back.
  gate_add: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id }), pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  gate_remove: {
    before: async (s) => {
      await run(s.db, "gate_add", NEIL, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, gate_category: null });
    },
    input: (s) => ({ rfp_id: s.rfp_id, gate_id: s.db.select().from(S.requirement_gates).all()[0].gate_id }),
    pages: (s) => [`/rfps/${s.rfp_id}/requirements`],
  },
  // D-584: a group Ask chose for gates goes back to what each had.
  gate_set_group: {
    before: (s, asAsk) => CASES.gate_remove!.before!(s, asAsk),
    input: (s) => ({ rfp_id: s.rfp_id, gate_ids: [s.db.select().from(S.requirement_gates).all()[0].gate_id], department_id: s.db.select().from(S.departments).all().find((d) => d.key === "finance")!.department_id }),
    pages: (s) => [`/rfps/${s.rfp_id}/requirements`],
  },
  // D-243: a place Ask set goes back to none; a confirm takes back each place it stored.
  destination_set: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, destination: "portal" }), pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  destination_set_rows: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id], destination: "spreadsheet_via_word" }), changes: 2, pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  destinations_confirm: { input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: null }), changes: 2, pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  // D-261: how a heading prints goes back to what it was.
  heading_print_set: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.scope.requirement_id, print: "hidden" }), pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  // D-342: a question's words left out come back.
  requirement_question_print_set: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, print: false }), pages: (s) => [`/rfps/${s.rfp_id}/requirements`] },
  // D-298: the compliance matrix's switch, a row's print tick, and a link taken off.
  matrix_switch: { input: (s) => ({ rfp_id: s.rfp_id, on: true, after_requirement_id: s.pricing.requirement_id }), pages: (s) => [`/rfps/${s.rfp_id}/drafting/matrix`] },
  matrix_print: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.collections.requirement_id, print: false }), pages: (s) => [`/rfps/${s.rfp_id}/drafting/matrix`] },
  matrix_unlink: {
    before: async (s) => {
      expect(linkMatrixRow(s.db, atButton(), { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, answered_by: s.collections.requirement_id }).ok).toBe(true);
    },
    input: (s) => ({ rfp_id: s.rfp_id, link_id: s.db.select().from(S.requirement_links).get()!.link_id }),
    pages: (s) => [`/rfps/${s.rfp_id}/drafting/matrix`],
  },
  // D-567: rows taken off an answer are covered by it again.
  answer_uncover: {
    before: async (s) => {
      expect(coverRows(s.db, atButton(), { rfp_id: s.rfp_id, answer_id: s.collections.requirement_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id] }).ok).toBe(true);
    },
    input: (s) => ({ rfp_id: s.rfp_id, answer_id: s.collections.requirement_id, requirement_ids: [s.references.requirement_id, s.phones.requirement_id] }),
    changes: 2,
    pages: (s) => [`/rfps/${s.rfp_id}`, `/rfps/${s.rfp_id}/requirements`, `/rfps/${s.rfp_id}/drafting/matrix`],
  },
  // D-248: a read of the instructions takes its suggestions back with it.
  destinations_read: {
    before: async (s) => {
      const text = "Pricing in Section 4 must be entered in the buyer's portal.";
      s.db.insert(S.requirements).values({ rfp_id: s.rfp_id, ordinal: 9, requirement_text: text, normalized_requirement: text, category: "other", kind: "instruction" }).run();
    },
    gateway: () =>
      createExtractStubGateway({
        outputs: {
          "AI-TASK-039": (input: unknown) => {
            const ref = /\[(R\d+)\] 4 · heading/.exec((input as { rows: { text: string } }).rows.text)?.[1] ?? "R0";
            return { status: "ok", failure: null, result: { places: [{ instruction: "I1", quote: "must be entered in the buyer's portal", rows: [ref], goes: "portal" }] } };
          },
        },
      }),
    input: (s) => ({ rfp_id: s.rfp_id }),
    pages: (s) => [`/rfps/${s.rfp_id}/requirements`],
  },
  decision_note_add: { input: (s) => ({ rfp_id: s.rfp_id, note: "Barb says they cut the volumes last time." }), pages: (s) => [`/rfps/${s.rfp_id}/decision`, `/rfps/${s.rfp_id}/decision/summary`] },
  buyer_question_add: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, question: "May references be from 2024?" }), pages: (s) => [`/rfps/${s.rfp_id}/qa`] },
  buyer_question_edit: {
    before: async (s) => buyerQuestion(s),
    input: (s) => ({ rfp_id: s.rfp_id, buyer_question_id: BQ, question: "May the three references be from 2024 or 2025?" }),
    pages: (s) => [`/rfps/${s.rfp_id}/qa`],
  },
  buyer_question_drop: { before: async (s) => buyerQuestion(s), input: (s) => ({ rfp_id: s.rfp_id, buyer_question_id: BQ }), pages: (s) => [`/rfps/${s.rfp_id}/qa`] },
  // A kept or dropped suggestion is open again; a dropped answer from an addendum is too.
  buyer_suggestion_keep: { before: async (s) => suggested(s), input: (s) => ({ rfp_id: s.rfp_id, key: "s1", question: null }), pages: (s) => [`/rfps/${s.rfp_id}/qa`] },
  buyer_suggestion_drop: { before: async (s) => suggested(s), input: (s) => ({ rfp_id: s.rfp_id, key: "s1" }), pages: (s) => [`/rfps/${s.rfp_id}/qa`] },
  addendum_answer_drop: { before: async (s) => addendumRead(s), input: (s) => ({ rfp_id: s.rfp_id, key: "a1" }), pages: (s) => [`/rfps/${s.rfp_id}/qa`] },
  // The RFP header and the expert directory.
  rfp_assign_owner: { input: (s) => ({ rfp_id: s.rfp_id, owner_id: "p-walt", lead_id: null, writer_id: "p-neil" }), pages: () => ["/rfps"] },
  rfp_save_details: { input: (s) => ({ rfp_id: s.rfp_id, rfp_name: "WR Berkley RFP 2027", client_short_name: "WRB", submission_deadline: "2026-11-02T17:00" }), role: "super_admin", pages: () => ["/rfps"] },
  person_set_away: { input: () => ({ person_id: "p-walt", until: "2099-01-15" }), pages: () => ["/people"] },
  directory_name_person: { input: () => ({ domain: "claims", subject: "Medical billing", line_of_business: null, role: "backup", person_id: "p-walt" }), pages: () => ["/people"] },
  // D-566 PR B: a sent bid leaves Sent bids to add; Undo lists it again.
  library_sent_bid_skip: {
    before: async (s) => {
      s.db.update(S.rfp_opportunities).set({ submission_state: "confirmed" }).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).run();
      s.db.delete(S.zoho_rfp_records).where(eq(S.zoho_rfp_records.rfp_id, s.rfp_id)).run();
      s.db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z-sent", rfp_id: s.rfp_id, submission_date: "2026-10-15" }).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, skip: true, note: "Lost; nothing to reuse." }),
    pages: () => ["/content/inbox"],
  },
  // Files and checks. Neil handled the pricing form by hand, earlier: undoing Ask's reopen puts his handling back, note and all.
  package_missing_handle: { before: async (s) => packageFiles(s), input: (s) => ({ rfp_id: s.rfp_id, item: "No pricing form came with the RFP.", note: "Asked the buyer." }), pages: PACKAGE_PAGE },
  package_missing_reopen: {
    before: async (s) => {
      packageFiles(s);
      await run(s.db, "package_missing_handle", NEIL, { rfp_id: s.rfp_id, item: "Pricing form", note: "Found it on the portal." });
    },
    input: (s) => ({ rfp_id: s.rfp_id, item: "Pricing form" }),
    pages: PACKAGE_PAGE,
  },
  package_file_correct: { before: async (s) => packageFiles(s), input: (s) => ({ rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "addendum", required_for_response: true }), pages: PACKAGE_PAGE },
  // D-524: a person says the RFP's new copy replaces the first one, of another name.
  package_file_replaces: {
    before: async (s) => {
      packageFiles(s);
      s.db.insert(S.package_items).values({ package_item_id: "pi-rfp-v2", rfp_id: s.rfp_id, source_type: "manual_upload", original_filename: "RFP v2.pdf", normalized_display_name: "RFP v2.pdf", captured_by: "joana.neal", document_type: "solicitation", version_status: "current", storage_reference: "x/RFP v2.pdf" }).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, package_item_id: "pi-rfp-v2", replaces: "pi-rfp" }),
    pages: PACKAGE_PAGE,
  },
  // D-524 PR 2: a question that came only from a background file goes off the list, and Undo puts it back.
  requirement_take_off_dropped: {
    before: async (s) => {
      s.db.insert(S.package_items).values({ package_item_id: "pi-old", rfp_id: s.rfp_id, source_type: "manual_upload", original_filename: "Old questions.xlsx", normalized_display_name: "Old questions.xlsx", captured_by: "joana.neal", document_type: "questionnaire", version_status: "reference", storage_reference: "x/Old questions.xlsx" }).run();
      const ref = s.db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: "pi-old", locator_type: "page", locator_value: "Sheet 1", captured_by: "joana.neal" }).returning().get().source_reference_id;
      s.db.update(S.requirements).set({ source_reference_ids: [ref] }).where(eq(S.requirements.requirement_id, s.phones.requirement_id)).run();
    },
    input: (s) => ({ rfp_id: s.rfp_id, requirement_ids: [s.phones.requirement_id] }),
    pages: PACKAGE_PAGE,
  },
  package_set_method: { input: (s) => ({ rfp_id: s.rfp_id, method: "email" }), pages: PACKAGE_PAGE },
  area_rename: { input: () => ({ domain: "claims", subject: "Medical billing", line_of_business: null, to: "Billing and claims" }), role: "super_admin", pages: () => ["/people"] },
  // The Library: an entry's own acts, the bulk ones over two entries, and the expert map's owners.
  library_entry_set_owner: library({ content_item_id: "ci-policy", owner_id: "p-neil", reason: null }),
  library_entry_set_writer: library({ content_item_id: "ci-policy", writer_id: "p-neil" }),
  library_entry_set_tags: library({ content_item_id: "ci-policy", field: "topic", values: ["information_security", "finance"] }),
  library_entry_set_type: library({ content_item_id: "ci-policy", content_type: "policy_or_control" }),
  // Both suggestions, and a date with a cadence, are two changes each: Undo names the topic and the line of business, the date and the cadence.
  library_entry_accept_suggestions: library({ content_item_id: "ci-policy" }, { changes: 2 }),
  library_entry_set_recheck: library({ content_item_id: "ci-policy", date: "2027-01-15", cadence: "quarterly" }),
  library_entry_set_restricted: library({ content_item_id: "ci-policy", restricted: true, reasons: [RESTRICTED_REASONS[0]] }),
  library_bulk_set_owner: library({ content_item_ids: ["ci-policy", "ci-access"], owner_id: "p-neil", reason: "Neil has security." }, { changes: 2 }),
  library_bulk_set_tags: library({ content_item_ids: ["ci-policy", "ci-access"], field: "lob", add: ["ARM"], remove: null, reason: null }, { changes: 2 }),
  library_bulk_set_review_date: library({ content_item_ids: ["ci-policy", "ci-access"], date: "2027-02-01", reason: null }, { changes: 2 }),
  library_owners_accept_suggestions: library({ person_id: "p-neil", content_item_ids: null }, { changes: 2 }),
  library_owners_accept_every_suggestion: library({}, { changes: 2 }),
  library_entry_set_one_client: library({ content_item_id: "ci-policy", one_client: true }),
  // A certificate whose entity and person came from its file name: both come back, its line of business with them.
  library_document_set_details: {
    before: async (s) => certificate(s),
    input: () => ({ content_item_id: "ci-coi", entity: "TSI Canada", person: "Jordan Rivers" }),
    pages: () => ["/content", "/content/ci-coi", "/content/review"],
  },
  fact_set_details: { input: () => ({ fact_id: "app-uptime", label: "Platform uptime", unit: "percent" }), pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`] },
  // D-536: a writer's new value and check come back, the check the change replaced with them.
  fact_change_value: { input: () => ({ fact_id: "app-uptime", value_text: "99.5%", where: "Q3 ops report" }), pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`] },
  // D-580: the fact comes back whole: who keeps it, its values, its open requests, and the answers that state it linked again.
  fact_delete: { input: () => ({ fact_id: "app-uptime" }), pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`] },
  fact_confirm: { input: () => ({ fact_id: "app-uptime", on: null }), pages: (s) => ["/content/facts", `/rfps/${s.rfp_id}/drafting/registry`] },
  rfp_set_next_step: { input: (s) => ({ rfp_id: s.rfp_id, text: "Waiting on the buyer's addendum", due: "2026-10-30" }), pages: () => ["/rfps"] },
  // D-568: a hand close, and a reopen of one Neil made by hand earlier.
  rfp_close: { input: (s) => ({ rfp_id: s.rfp_id, reason: "withdrawn", note: "Out of scope." }), pages: () => ["/rfps", "/today"] },
  rfp_reopen: {
    before: async (s) => run(s.db, "rfp_close", { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "b-1" }, { rfp_id: s.rfp_id, reason: "cancelled", note: "" }),
    input: (s) => ({ rfp_id: s.rfp_id }),
    pages: () => ["/rfps", "/today"],
  },
};

/** A certificate of insurance from the document library, dated by its file name. */
async function certificate(s: Setup) {
  s.db.insert(S.content_items)
    .values({
      content_item_id: "ci-coi",
      title: "Certificate of insurance",
      content_type: "attachment",
      content_text_or_reference: "Certificate of liability insurance.",
      content_hash: contentHash("Certificate of insurance", "Certificate of liability insurance."),
      trust_status: "imported_unreviewed",
      origin: "document_library",
      next_review_due_at: "2026-12-31T12:00:00.000Z",
      line_of_business_tags: ["OTHER"],
      metadata: { file: "COI_TSI_2026.pdf", valid_through: "2026-12-31", entity: "TSI", review_due_basis: "valid-through date in the file name" },
    })
    .run();
}

const SMEQ = "smeq-references";
const BQ = "bq-references";

/** Neil's expert question about 4.2, approved and waiting on him, with its open link. */
function expertQuestion(s: Setup) {
  s.db.insert(S.sme_questions)
    .values({
      sme_question_id: SMEQ,
      rfp_id: s.rfp_id,
      requirement_id: s.references.requirement_id,
      domain: "references",
      sme_person_id: "p-neil",
      subject: "Three references for WR Berkley",
      body: "Which three carriers can we name as references?",
      status: "awaiting_response",
      dispatch_approved_by: "nikki.parker",
      dispatch_approved_at: "2026-10-12T15:00:00.000Z",
      due_at: "2027-03-01T05:59:59.999Z",
    })
    .run();
  const link = createReviewRequest(s.db, { target_type: "sme_question", target_id: SMEQ, reviewer_person_id: "p-neil", requested_by: "nikki.parker", requested_action: "Three references", due_at: "2027-03-01T05:59:59.999Z" });
  expect(link).toMatchObject({ ok: true });
}

const DOC = "doc-references";

/** Neil's question about 4.2, sent on a document of its own (D-270). */
function expertDocument(s: Setup) {
  expertQuestion(s);
  s.db.insert(S.expert_documents).values({ expert_document_id: DOC, rfp_id: s.rfp_id, person_id: "p-neil", title: "References", mode: "items", created_by: "nikki.parker" }).run();
  s.db.update(S.sme_questions).set({ expert_document_id: DOC }).where(eq(S.sme_questions.sme_question_id, SMEQ)).run();
}

/** D-412: the W-9 linked to pages 3 to 4 of a file and out with Neil to fill in, on the expert document and question above. */
function formOut(s: Setup) {
  expertDocument(s);
  s.db.update(S.required_artifacts).set({ form_place: { requirement_id: null, package_item_id: "pi-forms", from_page: 3, to_page: 4, by: "nikki.parker", at: "2026-11-01T15:00:00.000Z" } }).where(eq(S.required_artifacts.required_artifact_id, s.w9.required_artifact_id)).run();
  s.db.update(S.expert_documents).set({ ask_kind: "complete_form", required_artifact_id: s.w9.required_artifact_id, title: "W-9" }).where(eq(S.expert_documents.expert_document_id, DOC)).run();
}

/** A question for the buyer Neil drafted by hand, about 4.2, waiting to send. */
function buyerQuestion(s: Setup) {
  s.db.insert(S.buyer_questions)
    .values({ buyer_question_id: BQ, rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, question_text: "May references be from 2024?", asked_by: "neil.brooks", created_at: "2026-10-12T15:00:00.000Z", updated_at: "2026-10-12T15:00:00.000Z" })
    .run();
}

/** The questions suggested from what the RFP leaves unclear: one, about 4.2. */
function suggested(s: Setup) {
  recordEvent(s.db, {
    correlation_id: "suggest-1",
    rfp_id: s.rfp_id,
    event_type: "buyer_question.suggested",
    actor_type: "system",
    actor_id: "rfp.suggestBuyerQuestions",
    related_object_type: "rfp_opportunity",
    related_object_id: s.rfp_id,
    metadata: { suggestions: [{ key: "s1", question: "Must the references be carriers?", requirement_id: s.references.requirement_id, label: "4.2", why: "4.2 does not say what kind of client counts." }] },
  });
}

/** An addendum read for its answers: one, to a question another bidder asked. */
function addendumRead(s: Setup) {
  recordEvent(s.db, {
    correlation_id: "addendum-1",
    rfp_id: s.rfp_id,
    event_type: READ_EVENT,
    actor_type: "system",
    actor_id: "rfp.readAddendumAnswers",
    related_object_type: "package_item",
    related_object_id: "pi-addendum-1",
    metadata: {
      answers: [
        { key: "a1", package_item_id: "pi-addendum-1", file: "Addendum 1.pdf", locator: "page 2", question: "Is pricing fixed for three years?", answer: "Yes.", quote: "Yes.", buyer_question_id: null, requirement_id: null, label: null },
      ],
    },
  });
}

/** Files and checks. */
function PACKAGE_PAGE(s: Setup) {
  return [`/rfps/${s.rfp_id}/package`];
}

/** One file the inventory typed, and its list of what may be missing, so Files and checks has something to correct and handle. */
function packageFiles(s: Setup) {
  s.db.insert(S.package_items)
    .values({ package_item_id: "pi-rfp", rfp_id: s.rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "joana.neal", document_type: "solicitation", version_status: "current", storage_reference: "x/RFP.pdf" })
    .run();
  recordEvent(s.db, {
    rfp_id: s.rfp_id,
    event_type: "package.inventory_recorded",
    actor_type: "system",
    actor_id: "ingest.inventory",
    correlation_id: "inv-1",
    metadata: { suspected_missing: ["Pricing form", "Signed addenda"] },
  });
}

/**
 * Acts whose reverse is verified in a file of its own, because the act's work runs after it returns:
 * Draft all drafts in a background run, whose model calls and retrieval stay on the record.
 */
const OWN_FILE: Record<string, string> = {
  draft_all: "draft-undo.test.ts",
  sme_question_draft: "../review/sme-actions.test.ts",
  // A version's checks read it in a background run after the act returns.
  answer_draft: "draft-undo.test.ts",
  answer_restore_version: "draft-undo.test.ts",
  answer_restore: "draft-undo.test.ts",
  answer_copy_same: "draft-undo.test.ts",
  answer_reuse_last_time: "draft-undo.test.ts",
  // Version history is append-only, so Undo puts a Save's earlier words back as the next version.
  library_entry_edit: "../library/library-undo.test.ts",
  // D-566: an added entry is erased and a rejected answer offered again, so the record keeps both events.
  library_inbox_decide: "../library/inbox-decide.test.ts",
  library_inbox_decide_many: "../library/inbox-decide.test.ts",
  // A table is kept from a table Signet drew in the person's own turn, on the eval fixture's pages.
  insights_keep_table: "../insights/kept-undo.test.ts",
  insights_remove_table: "../insights/kept-undo.test.ts",
  // D-222: files are never deleted and a tie keeps its history, so a reversed exhibit act leaves its rows marked, not gone.
  exhibit_add_from_library: "../exhibits/exhibits.test.ts",
  exhibit_tie: "../exhibits/exhibits.test.ts",
  exhibit_untie: "../exhibits/exhibits.test.ts",
  exhibit_take_off: "../exhibits/exhibits.test.ts",
  exhibit_put_back: "../exhibits/exhibits.test.ts",
  exhibit_use_version: "../exhibits/exhibits.test.ts",
  // The files and the rows of one Add files act, and the round trip of its Undo.
  package_files_remove: "../ingest/remove-files.test.ts",
  // D-233: a graphic's act saves a version, which Undo this turn withdraws as it does a restore.
  answer_figure_insert: "../exhibits/figure-acts.test.ts",
  answer_figure_remove: "../exhibits/figure-acts.test.ts",
  answer_figure_move: "../exhibits/figure-acts.test.ts",
  // D-572: a receipt taken back is kept and marked, and the Library entries it added are archived, not deleted.
  submission_record_receipt: "../export/receipt-undo.test.ts",
  submission_receipt_take_back: "../export/receipt-undo.test.ts",
};

describe("verified reverse: every reverse puts back exactly what its act changed", () => {
  it("has a case for every act Undo this turn reverses, and a reverse for every event those acts write", () => {
    expect([...Object.keys(CASES), ...Object.keys(OWN_FILE)].sort()).toEqual(
      definitions()
        .filter((d) => d.undo === "reversed")
        .map((d) => d.name)
        .sort(),
    );
  });

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: Undo this turn puts back every row and every page as they were, with Ask's acts off, and only appends`, async () => {
      const s = setup();
      const turn = turnOf(s.db, s.rfp_id);
      const { turn_id } = turn;
      const asAsk: Principal = { ...turn.asAsk, role: c.role ?? turn.asAsk.role };
      await c.before?.(s, asAsk);
      const more = c.pages?.(s) ?? [];
      // A page read can keep a setting of its own (the first read writes it), so the pages are read first.
      const pagesBefore = await pages(s.db, s.rfp_id, more);
      const rowsBefore = rows(s.db);
      const logBefore = events(s.db);

      await run(s.db, name as keyof typeof REGISTRY, asAsk, c.input(s), c.gateway?.());
      expect(diff(rowsBefore, rows(s.db)).length + (events(s.db).length - logBefore.length), "the act changed something").toBeGreaterThan(0);
      const wrote = events(s.db).slice(logBefore.length);
      expect(wrote.length).toBeGreaterThan(0);
      for (const e of wrote) {
        expect(reverserOf(e), `${name} writes ${e.event_type}`).toBeDefined();
        expect(e.metadata).toMatchObject({ via: "ask", turn_id });
      }

      // Ask's acts go off; a person can still take back what Ask did.
      vi.stubEnv("ASK_ACTS", "");
      const undone = undoTurn(s.db, atButton(c.role), turn_id);
      expect(undone).toMatchObject({ ok: true, reversed: Array.from({ length: c.changes ?? 1 }, () => expect.any(String)), kept: [] });

      expect(diff(rowsBefore, rows(s.db))).toEqual([]);
      expect(await pages(s.db, s.rfp_id, more)).toEqual(pagesBefore);

      // Nothing in the record changed or went; each new event reverses one the act wrote, as Ask, and names no turn.
      const after = events(s.db);
      expect(after.slice(0, logBefore.length + wrote.length)).toEqual([...logBefore, ...wrote]);
      const reversals = after.slice(logBefore.length + wrote.length);
      expect(reversals.map((e) => e.metadata.reverses).sort()).toEqual(wrote.map((e) => e.event_id).sort());
      for (const e of reversals) {
        expect(e.metadata).toMatchObject({ via: "ask", undoes_turn: turn_id, reverses_type: wrote.find((w) => w.event_id === e.metadata.reverses)!.event_type });
        expect(e.metadata.turn_id).toBeUndefined();
        expect(e.actor_id).toBe(JOANA.actor_id);
      }
      expect(undoViews(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: { open: 0, undone: c.changes ?? 1 } });
    });
  }
});

describe("Undo this turn on Requirements", () => {
  it("names each change as the page names its row, a join as two", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "requirement_add", asAsk, { rfp_id: s.rfp_id, after: s.phones.requirement_id, text: "Describe your disaster recovery.", label: "4.4", mandatory_level: "mandatory", kind: "question", heading_level: null });
    await run(s.db, "requirement_join_next", asAsk, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, next_id: s.phones.requirement_id });
    await run(s.db, "artifact_attach_file", asAsk, { rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, content_item_id: s.coiFile.content_item_id });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({
      ok: true,
      reversed: ["Attached “COI - TSI - exp 2027-03-31” to “Certificate of Insurance”", "Took 4.3 off the list, joined into 4.2", "Joined 4.3 into 4.2", "Added 4.4"],
    });
  });

  it("takes back a heading join whole: both headings, the rows tied to the lower one and its expert request (D-564)", async () => {
    const s = setup();
    const heading = (ordinal: number, text: string, level: number) =>
      s.db.insert(S.requirements).values({ rfp_id: s.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: "heading", heading_level: level, mandatory_level: "informational", source_reference_ids: [] }).returning().get();
    const top = heading(-2, "2.2.1", 2);
    const title = heading(-1, "Scope of Work", 3);
    s.db.update(S.requirements).set({ parent_requirement_id: title.requirement_id }).where(eq(S.requirements.requirement_id, s.references.requirement_id)).run();
    s.db.insert(S.expert_documents).values({ rfp_id: s.rfp_id, person_id: "p-walt", heading_requirement_id: title.requirement_id, title: "Scope of Work", mode: "items", created_by: "joana.neal" }).run();
    const before = rows(s.db);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "requirement_join", asAsk, { rfp_id: s.rfp_id, requirement_ids: [top.requirement_id, title.requirement_id] });
    expect(s.db.select().from(S.requirements).where(eq(S.requirements.requirement_id, s.references.requirement_id)).get()!.parent_requirement_id).not.toBe(title.requirement_id);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true });
    expect(diff(before, rows(s.db))).toEqual([]);
  });

  it("leaves a requirement someone has corrected since, as they left it", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "requirement_edit", asAsk, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, text: "Name three client references.", label: "4.2", mandatory_level: "scored", kind: "question", heading_level: null });
    await run(s.db, "requirement_edit", NEIL, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, text: "Name three carrier references.", label: "4.2", mandatory_level: "scored", kind: "question", heading_level: null });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Corrected 4.2", why: "4.2 has changed since, so it stays as it is now." }] });
    expect(s.db.select().from(S.requirements).where(eq(S.requirements.requirement_id, s.references.requirement_id)).get()!.requirement_text).toBe("Name three carrier references.");
  });

  it("leaves a requirement it added once someone has drafted an answer to it", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "requirement_add", asAsk, { rfp_id: s.rfp_id, after: s.phones.requirement_id, text: "Describe your disaster recovery.", label: "4.4", mandatory_level: "mandatory", kind: "question", heading_level: null });
    const added = s.db.select().from(S.requirements).where(eq(S.requirements.source_label, "4.4")).get()!;
    s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: added.requirement_id, version: 1, response_text: "TSI keeps a warm site.", status: "drafted" }).run();
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Added 4.4", why: "4.4 has work on it now, so it stays." }] });
    expect(s.db.select().from(S.requirements).where(eq(S.requirements.requirement_id, added.requirement_id)).get()).toBeDefined();
  });

  it("leaves a form someone has attached a file to since it cleared it", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "artifact_attach_file", NEIL, { rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id, content_item_id: s.coiFile.content_item_id });
    await run(s.db, "artifact_clear", asAsk, { rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id });
    await run(s.db, "artifact_mark_provided", NEIL, { rfp_id: s.rfp_id, required_artifact_id: s.coi.required_artifact_id });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Cleared “Certificate of Insurance”", why: "“Certificate of Insurance” has changed since, so it stays as it is now." }] });
    expect(s.db.select().from(S.required_artifacts).where(eq(S.required_artifacts.required_artifact_id, s.coi.required_artifact_id)).get()).toMatchObject({ provided: true, content_item_id: null, provided_by: NEIL.actor_id });
  });

  it("never takes back a person's word that a form is provided outside the library", () => {
    const e = { event_type: "required_artifact.provided", metadata: { source: "outside_library", via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(e)).toBeUndefined();
    expect(reverserOf({ ...e, metadata: { source: "library", via: "ask" } })).toBeDefined();
    // An event written before the key moved says how under `via`.
    expect(reverserOf({ ...e, metadata: { via: "key_personnel" } })).toBeDefined();
  });

  it("never takes back an expert's copy put in for a form: the form or its exhibit (D-401)", () => {
    const provided = { event_type: "required_artifact.provided", metadata: { source: "expert_file", via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(provided)).toBeUndefined();
    const added = { event_type: "exhibit.added", metadata: { how: "expert_file", via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(added)).toBeUndefined();
    expect(reverserOf({ ...added, metadata: { how: "upload", via: "ask" } })).toBeDefined();
  });
});

describe("Undo this turn on Drafting", () => {
  it("names an owner and the notes as the Draft page does", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "owner_assign", asAsk, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, owner_id: "p-neil", reason: null });
    await run(s.db, "drafting_notes_save", asAsk, { rfp_id: s.rfp_id, notes: "Call the client the carrier throughout." });
    await run(s.db, "drafting_notes_save", asAsk, { rfp_id: s.rfp_id, notes: "" });
    // The two saves are one change to the notes, taken back together.
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, reversed: ["Saved the drafting notes and cleared the drafting notes", "Assigned 4.2"] });
    expect(s.db.select().from(S.rfp_opportunities).get()!.drafting_notes).toBeNull();
  });

  it("leaves an owner someone has changed since, as they left it", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "owner_assign", asAsk, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, owner_id: "p-neil", reason: null });
    await run(s.db, "owner_assign", NEIL, { rfp_id: s.rfp_id, requirement_id: s.references.requirement_id, owner_id: "p-joana", reason: null });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Assigned 4.2", why: "4.2 has a different owner since, so it stays as it is now." }] });
    expect(s.db.select().from(S.requirements).where(eq(S.requirements.requirement_id, s.references.requirement_id)).get()!.proposed_domain_owner_id).toBe("p-joana");
  });

  it("leaves the notes someone has rewritten since, as they left them", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "drafting_notes_save", asAsk, { rfp_id: s.rfp_id, notes: "Call the client the carrier throughout." });
    await run(s.db, "drafting_notes_save", NEIL, { rfp_id: s.rfp_id, notes: "Call the client WR Berkley." });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Saved the drafting notes", why: "The drafting notes changed since, so they stay as they are now." }] });
    expect(s.db.select().from(S.rfp_opportunities).get()!.drafting_notes).toBe("Call the client WR Berkley.");
  });

  it("never takes back the owners a fill placed by its own reading", () => {
    const e = { event_type: "requirement.owner_assigned", metadata: { rule: "domain_default", via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(e)).toBeUndefined();
    expect(reverserOf({ ...e, metadata: { rule: "manual", via: "ask" } })).toBeDefined();
  });
});

describe("Undo this turn on Q&A and Expert questions", () => {
  const questions = (s: Setup) => s.db.select().from(S.buyer_questions).all();

  it("names each change as Q&A does, and takes back a question added and reworded in one turn, leaving no row", async () => {
    const s = setup();
    suggested(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "buyer_question_add", asAsk, { rfp_id: s.rfp_id, requirement_id: null, question: "May references be from 2024?" });
    const added = questions(s)[0];
    await run(s.db, "buyer_question_edit", asAsk, { rfp_id: s.rfp_id, buyer_question_id: added.buyer_question_id, question: "May the references be from 2024 or 2025?" });
    await run(s.db, "buyer_suggestion_keep", asAsk, { rfp_id: s.rfp_id, key: "s1", question: null });
    expect(openSuggestions(s.db, s.rfp_id)).toEqual([]);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({
      ok: true,
      reversed: [
        "Added the suggested question “Must the references be carriers?” for the buyer",
        "Changed the words of the question “May references be from 2024?” for the buyer",
        "Added the question “May references be from 2024?” for the buyer",
      ],
      kept: [],
    });
    expect(questions(s)).toEqual([]);
    // Both sides of each pair stay on the record, and the suggestion is open again.
    const types = events(s.db).filter((e) => e.event_type.startsWith("buyer_question.") && e.event_type !== "buyer_question.suggested").map((e) => e.event_type);
    expect(types.sort()).toEqual(["buyer_question.drafted", "buyer_question.drafted", "buyer_question.edited", "buyer_question.edited", "buyer_question.withdrawn", "buyer_question.withdrawn"]);
    expect(openSuggestions(s.db, s.rfp_id).map((x) => x.key)).toEqual(["s1"]);
  });

  it("leaves a question sent to the buyer since it was added", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "buyer_question_add", asAsk, { rfp_id: s.rfp_id, requirement_id: null, question: "May references be from 2024?" });
    await run(s.db, "buyer_questions_mark_sent", NEIL, { rfp_id: s.rfp_id, buyer_question_ids: [questions(s)[0].buyer_question_id] });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Added the question “May references be from 2024?” for the buyer", why: "It was sent to the buyer since, so it stays." }] });
    expect(questions(s)).toMatchObject([{ status: "sent" }]);
  });

  it("leaves words someone changed since, as they left them", async () => {
    const s = setup();
    buyerQuestion(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "buyer_question_edit", asAsk, { rfp_id: s.rfp_id, buyer_question_id: BQ, question: "May the references be from 2024 or 2025?" });
    await run(s.db, "buyer_question_edit", NEIL, { rfp_id: s.rfp_id, buyer_question_id: BQ, question: "May the references be insurers?" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ why: "Its words changed since, so they stay." }] });
    expect(questions(s)[0].question_text).toBe("May the references be insurers?");
  });

  it("puts a dropped question back where it waited: on the buyer", async () => {
    const s = setup();
    buyerQuestion(s);
    s.db.update(S.buyer_questions).set({ status: "sent", sent_by: "neil.brooks", sent_at: "2026-10-12T16:00:00.000Z", updated_at: "2026-10-12T16:00:00.000Z" }).run();
    const before = questions(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "buyer_question_drop", asAsk, { rfp_id: s.rfp_id, buyer_question_id: BQ });
    expect(questions(s)).toMatchObject([{ status: "withdrawn" }]);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, reversed: ["Dropped the question “May references be from 2024?” for the buyer"] });
    expect(questions(s)).toEqual(before);
  });

  it("leaves a suggestion dropped once new questions were suggested", async () => {
    const s = setup();
    suggested(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "buyer_suggestion_drop", asAsk, { rfp_id: s.rfp_id, key: "s1" });
    suggested(s);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, kept: [{ what: "Dropped the suggested question “Must the references be carriers?”", why: "New questions were suggested since, so that one stays dropped." }] });
  });

  it("leaves an addendum's answer dropped once the addendum was read again", async () => {
    const s = setup();
    addendumRead(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "addendum_answer_drop", asAsk, { rfp_id: s.rfp_id, key: "a1" });
    addendumRead(s);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, kept: [{ what: "Dropped an answer found in an addendum", why: "The addendum was read again since, so that answer stays dropped." }] });
  });

  it("leaves an expert question's due date someone moved again", async () => {
    const s = setup();
    expertQuestion(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "sme_question_due_set", asAsk, { rfp_id: s.rfp_id, sme_question_id: SMEQ, due: "2027-03-15" });
    await run(s.db, "sme_question_due_set", NEIL, { rfp_id: s.rfp_id, sme_question_id: SMEQ, due: "2027-03-20" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Moved an expert question's due date", why: "Its due date changed since, so it stays." }] });
  });

  it("never takes back a question an addendum's answer wrote, or Undo's own drop", () => {
    const drafted = { event_type: "buyer_question.drafted", metadata: { addendum_answer: "a1", via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(drafted)).toBeUndefined();
    expect(reverserOf({ ...drafted, metadata: { via: "ask" } })).toBeDefined();
    const dropped = { event_type: "buyer_question.withdrawn", previous_state: "draft", metadata: { via: "ask" } } as unknown as Parameters<typeof reverserOf>[0];
    expect(reverserOf(dropped)).toBeDefined();
    expect(reverserOf({ ...dropped, metadata: { via: "ask", reverses: "e1" } })).toBeUndefined();
  });
});

describe("undoTurn", () => {
  it("takes the turn's changes back newest first, as a stack, and names each", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_add_task", asAsk, { rfp_id: s.rfp_id, title: "Send the questions", due: "2026-10-20" });
    const added = s.db.select().from(S.tasks).where(eq(S.tasks.title, "Send the questions")).get()!;
    // The task Ask added, then gave to Neil: the assignment comes back first, so the task is as it went on, and comes off.
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: added.task_id, owner_id: "p-neil" });
    expect(undoViews(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: { open: 2, undone: 0 } });

    const undone = undoTurn(s.db, atButton(), turn_id);
    expect(undone).toEqual({
      ok: true,
      message: "Undid 2 changes.",
      reversed: ["Assigned “Send the questions”", "Added “Send the questions”"],
      kept: [],
      dismissed: 0,
      withdrawn: 0,
      undo: { open: 0, undone: 2 },
      refresh: [`/rfps/${s.rfp_id}`],
    });
    expect(s.db.select().from(S.tasks).where(eq(S.tasks.task_id, added.task_id)).get()).toBeUndefined();
  });

  it("stops at the newest change someone has changed since, and leaves everything older", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    await run(s.db, "plan_edit_milestone", asAsk, { rfp_id: s.rfp_id, milestone_id: s.milestone.milestone_id, title: "Pink team review", date: "2026-10-26" });
    // Nikki renames the milestone again on the page.
    s.db.update(S.project_milestones).set({ title: "Gold team review" }).where(eq(S.project_milestones.milestone_id, s.milestone.milestone_id)).run();

    const undone = undoTurn(s.db, atButton(), turn_id);
    expect(undone).toMatchObject({
      ok: false,
      code: "moved_on",
      reversed: [],
      kept: [
        { what: "Renamed the milestone “Red team review” to “Pink team review”", why: "“Gold team review” has changed since, so it stays as it is now." },
        { what: "Assigned “Draft security answers”", why: "Undo stopped at a newer change, so this one stays too." },
      ],
      undo: { open: 2, undone: 0 },
    });
    expect((undone as { message: string }).message).toBe(
      "“Gold team review” has changed since, so it stays as it is now. Undo stopped there, so 1 older change stays too. Look at it on the page; pressing Undo again will not change it.",
    );
    expect(s.db.select().from(S.tasks).where(eq(S.tasks.task_id, s.planned.task_id)).get()!.owner_id).toBe("p-neil");
  });

  it("takes back the newer changes before the one that stopped it, and says which", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    await run(s.db, "plan_set_milestone_status", asAsk, { rfp_id: s.rfp_id, milestone_id: s.milestone.milestone_id, status: "complete" });
    // Neil hands the task back to its role on the page, in a turn of his own or by hand.
    assignTaskOwner(s.db, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: null, actor_id: "neil.brooks" });

    const undone = undoTurn(s.db, atButton(), turn_id);
    expect(undone).toMatchObject({ ok: false, code: "moved_on", reversed: ["Set the milestone “Red team review” to complete"], kept: [{ what: "Assigned “Draft security answers”" }] });
    expect((undone as { message: string }).message).toMatch(/^Undid 1 change\. “Draft security answers” has changed since, so it stays as it is now\. Undo stopped there\./);
    expect(s.db.select().from(S.project_milestones).get()).toMatchObject({ status: "not_started", actual_at: null });
  });

  it("never leaves an act half reversed: a rename and a new date saved together come back together or not at all", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_edit_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, title: "Draft the security section", due: "2026-10-20" });
    editTask(s.db, { rfp_id: s.rfp_id, task_id: s.planned.task_id, title: "Security, final", actor_id: "neil.brooks" });

    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({
      ok: false,
      code: "moved_on",
      reversed: [],
      kept: [{ what: "Renamed “Draft security answers” to “Draft the security section” and moved its due date", why: "“Security, final” has changed since, so it stays as it is now." }],
    });
    // The due date the turn set stays too: its reverse ran first, and rolled back with the rename's.
    expect(s.db.select().from(S.tasks).where(eq(S.tasks.task_id, s.planned.task_id)).get()).toMatchObject({ title: "Security, final", due_at: "2026-10-20T00:00:00.000Z" });
    expect(events(s.db).filter((e) => e.metadata.undoes_turn)).toEqual([]);
  });

  it("names every part of one change, oldest first: a rename and a new due date read as one line", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_edit_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, title: "Draft the security section", due: "2026-10-20" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, message: "Undid 1 change.", reversed: ["Renamed “Draft security answers” to “Draft the security section” and moved its due date"] });
    expect(s.db.select().from(S.tasks).where(eq(S.tasks.task_id, s.planned.task_id)).get()).toMatchObject({ title: "Draft security answers", due_at: "2026-10-22T00:00:00.000Z" });
  });

  it("leaves a change on an RFP closed since", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    s.db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Assigned “Draft security answers”", why: "The RFP is closed now, so nothing on it changes." }] });
  });

  it("covers what the maker pressed on the turn's cards, and lists a pressed act it cannot reverse without stopping", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    // A marked conversation puts acts on cards: Joana presses one for a reversible act, and one for an act with no reverse.
    const rename = await mintCard(s.db, REGISTRY.plan_edit_milestone as unknown as ActionDef, asAsk, { rfp_id: s.rfp_id, milestone_id: s.milestone.milestone_id, title: "Pink team review", date: "2026-10-26" });
    const sort = REGISTRY.plan_set_kickoff_questions as unknown as ActionDef;
    expect(sort.undo).toBe("none");
    if (!rename.ok) throw new Error(rename.message);
    const panel: Principal = { ...JOANA, via: "ask", correlation_id: "press-1" };
    expect(await press(s.db, panel, { card_id: rename.card_id, decision: "accepted" })).toMatchObject({ ok: true });

    const fixed = s.db.insert(S.proposed_changes).values({ source: "chat", target_type: "action", target_id: "plan_draw", action: "plan_draw", action_input: {}, preview: { says: "Draw the plan again", shows: null }, versions_read: {}, created_by: JOANA.actor_id, batch_id: turn_id, rfp_id: s.rfp_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "Draw the plan again", decision: "accepted", decided_by: JOANA.actor_id, seal: "x" }).returning().get();

    // D-451: a pressed mark stays too, and says how it can be changed rather than that it cannot be undone.
    s.db.insert(S.proposed_changes).values({ source: "chat", target_type: "action", target_id: "sheet_mark", action: "sheet_mark", action_input: {}, preview: { says: "Mark the row", shows: null }, versions_read: {}, created_by: JOANA.actor_id, batch_id: turn_id, rfp_id: s.rfp_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "Mark the row", decision: "accepted", decided_by: JOANA.actor_id, seal: "x" }).run();

    const undone = undoTurn(s.db, atButton(), turn_id);
    expect(undone).toMatchObject({
      ok: true,
      reversed: ["Renamed the milestone “Red team review” to “Pink team review”", "Assigned “Draft security answers”"],
      kept: [
        { what: "Draw the plan again", why: "You pressed its card, and it cannot be undone." },
        { what: "Mark the row", why: "You pressed its card. You can change this mark on the row." },
      ],
      message: "Undid 2 changes. 2 changes stay.",
    });
    expect(fixed.decision).toBe("accepted");
    expect(s.db.select().from(S.project_milestones).get()!.title).toBe("Red team review");
  });

  it("dismisses the cards the turn left waiting, so nothing from it can be pressed later", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, REGISTRY.plan_assign_task as unknown as ActionDef, asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    if (!card.ok) throw new Error(card.message);

    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, reversed: [], dismissed: 1, message: "Dismissed 1 card it left for you." });
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, card.card_id)).get()).toMatchObject({ decision: "rejected", decided_by: JOANA.actor_id });
    expect(await press(s.db, { ...JOANA, via: "ask", correlation_id: "press-2" }, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: false, code: "stale_card" });
  });

  it("withdraws the answer words the turn proposed that still wait, and lists accepted ones as staying", async () => {
    const s = setup();
    const { turn_id } = turnOf(s.db, s.rfp_id);
    const question = (label: string) => s.db.select().from(S.requirements).where(eq(S.requirements.source_label, label)).get()!.requirement_id;
    const propose = (label: string, decision: "pending" | "accepted") =>
      s.db
        .insert(S.proposed_changes)
        .values({
          source: "chat",
          batch_id: turn_id,
          rfp_id: s.rfp_id,
          target_type: "response_item",
          target_id: question(label),
          base_version: 1,
          base_text: "TSI has served carriers since 1970.",
          current_version: 1,
          proposed_text: "TSI has served carriers around the clock since 1970.",
          decision,
          created_by: JOANA.actor_id,
          ...(decision === "accepted" ? { decided_by: JOANA.actor_id, result_version: 2 } : {}),
        })
        .returning()
        .get();
    const waiting = propose("3.3.1", "pending");
    propose("4.1", "accepted");
    expect(undoViews(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: { open: 1, undone: 0 } });
    const answers = s.db.select().from(S.response_items).all();

    expect(undoTurn(s.db, atButton(), turn_id)).toEqual({
      ok: true,
      message: "Withdrew the new words it proposed for 1 answer. 1 change stays.",
      reversed: [],
      kept: [{ what: "New words for 4.1", why: "They were accepted as version 2, so they stay; the earlier words are in the answer's history." }],
      dismissed: 0,
      withdrawn: 1,
      undo: { open: 0, undone: 1 },
      refresh: [`/rfps/${s.rfp_id}`],
    });
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, waiting.proposed_change_id)).get()).toMatchObject({
      decision: "rejected",
      decided_by: JOANA.actor_id,
      note: "Withdrawn when its turn was undone.",
    });
    expect(events(s.db).filter((e) => e.event_type === "proposed_change.rejected")).toMatchObject([
      // Decided as any proposal is: under the turn that proposed it, naming the turn undone.
      {
        correlation_id: turn_id,
        actor_type: "user",
        actor_id: JOANA.actor_id,
        related_object_id: question("3.3.1"),
        reason: "Withdrawn when its turn was undone.",
        metadata: { via: "ask", source: "chat", batch_id: turn_id, base_version: 1, result_version: null, edited: false, undoes_turn: turn_id },
      },
    ]);
    expect(events(s.db).find((e) => e.event_type === "proposed_change.rejected")!.metadata.turn_id).toBeUndefined();
    // Withdrawing is the undo, not an act of the day's.
    expect(doneToday(s.db, JOANA.actor_id).map((a) => a.title)).toEqual([]);
    // No answer's words changed: a proposal was only ever waiting.
    expect(s.db.select().from(S.response_items).all()).toEqual(answers);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing this turn changed can be undone from here. Each change below says why. Change it on its page instead.", withdrawn: 0 });
  });

  it("leaves words waiting on an RFP closed since, and says why", async () => {
    const s = setup();
    const { turn_id } = turnOf(s.db, s.rfp_id);
    const target = s.db.select().from(S.requirements).where(eq(S.requirements.source_label, "4.1")).get()!.requirement_id;
    const waiting = s.db
      .insert(S.proposed_changes)
      .values({ source: "chat", batch_id: turn_id, rfp_id: s.rfp_id, target_type: "response_item", target_id: target, base_version: 1, base_text: "TSI has served carriers since 1970.", current_version: 1, proposed_text: "TSI has served carriers for fifty years.", created_by: JOANA.actor_id })
      .returning()
      .get();
    s.db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing this turn changed can be undone from here. Each change below says why. Change it on its page instead.", withdrawn: 0, kept: [{ what: "New words for 4.1", why: "The RFP is closed now, so nothing on it changes." }] });
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, waiting.proposed_change_id)).get()!.decision).toBe("pending");
  });

  it("says when nothing is left, and a second undo changes nothing", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true });
    const log = events(s.db).length;
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
    expect(events(s.db)).toHaveLength(log);
  });

  it("is only for the person whose turn it was, while they can write and the turn has ended", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "super_admin", via: "button", correlation_id: "undo-2" };
    expect(undoTurn(s.db, neil, turn_id)).toEqual({ ok: false, code: "not_allowed", error: "Nothing was done: that turn is not one of yours, or it no longer exists. Open the conversation again from Your conversations.", message: "Nothing was done: that turn is not one of yours, or it no longer exists. Open the conversation again from Your conversations." });
    expect(undoTurn(s.db, atButton("viewer"), turn_id)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(undoTurn(s.db, atButton(), "ask.joana.neal.nope")).toMatchObject({ ok: false, code: "not_allowed" });
    s.db.update(S.ask_turns).set({ status: "running" }).where(eq(S.ask_turns.turn_id, turn_id)).run();
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was undone: this turn is still running. Stop it first, then undo it." });
    expect(s.db.select().from(S.tasks).where(eq(S.tasks.task_id, s.planned.task_id)).get()!.owner_id).toBe("p-neil");
  });
});

describe("what reads an undone change", () => {
  it("Activity keeps the pair in view and says plainly what was undone; Done today drops both", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_assign_task", asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    expect(doneToday(s.db, JOANA.actor_id).map((d) => d.title)).toEqual(["Assigned a plan task"]);
    undoTurn(s.db, atButton(), turn_id);

    const rows = activityView(s.db, s.rfp_id).rows.filter((r) => r.event_type === "task.owner_assigned");
    expect(rows.map((r) => [r.label, r.via, r.reason])).toEqual([
      ["Plan task assigned", "ask", null],
      ["Undid: Plan task assigned", "ask", "Undo this turn in Ask put this back."],
    ]);
    expect(doneToday(s.db, JOANA.actor_id)).toEqual([]);
  });

  it("a section reads exactly as before its undone mark, and a later mark by hand still counts", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "section_mark_ready", asAsk, { rfp_id: s.rfp_id, section_id: s.scope.requirement_id });
    expect(readySections(s.db, s.rfp_id).has(s.scope.requirement_id)).toBe(true);
    undoTurn(s.db, atButton(), turn_id);
    expect(sectionStates(s.db, s.rfp_id).size).toBe(0);
    await run(s.db, "section_mark_ready", { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "b-2" }, { rfp_id: s.rfp_id, section_id: s.scope.requirement_id });
    expect(sectionStates(s.db, s.rfp_id).get(s.scope.requirement_id)).toMatchObject({ state: "ready", by: "neil.brooks" });
  });
});

// A failed turn's note says only what is true of what it left.
describe("what a failed turn left behind", () => {
  it("says nothing was changed only when it wrote nothing, and names what Undo can still take back", async () => {
    const s = setup();
    const quiet = turnOf(s.db, s.rfp_id);
    const acted = turnOf(s.db, s.rfp_id);
    await run(s.db, "plan_add_task", acted.asAsk, { rfp_id: s.rfp_id, title: "Send the questions", due: "2026-10-20" });
    expect(failedWrote(s.db, JOANA, [quiet.turn_id, acted.turn_id])).toEqual({ [quiet.turn_id]: "nothing", [acted.turn_id]: "undo" });
    // Once undone, what it did is still on the record, and nothing is left to take back.
    expect(undoTurn(s.db, atButton(), acted.turn_id)).toMatchObject({ ok: true });
    expect(failedWrote(s.db, JOANA, [acted.turn_id])).toEqual({ [acted.turn_id]: "stays" });
    expect(failedWrote(s.db, JOANA, [])).toEqual({});
  });

  it("says its cards wait when all it left is cards, and what it did once one is pressed", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, REGISTRY.plan_draw as unknown as ActionDef, asAsk, { rfp_id: s.rfp_id });
    if (!card.ok) throw new Error(card.message);
    // A marked conversation under ASK_ACTS_MARKED=cards cards an act Undo reverses too: nothing of it has run either.
    const assign = await mintCard(s.db, REGISTRY.plan_assign_task as unknown as ActionDef, asAsk, { rfp_id: s.rfp_id, task_id: s.planned.task_id, owner_id: "p-neil" });
    if (!assign.ok) throw new Error(assign.message);
    expect(failedWrote(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: "cards" });

    expect(await press(s.db, { ...JOANA, via: "ask", correlation_id: "press-1" }, { card_id: assign.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(failedWrote(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: "undo" });
    expect(await press(s.db, { ...JOANA, via: "ask", correlation_id: "press-2" }, { card_id: card.card_id, decision: "rejected" })).toMatchObject({ ok: true });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true });
    expect(failedWrote(s.db, JOANA, [turn_id])).toEqual({ [turn_id]: "stays" });
  });
});

describe("Undo this turn on Draft › Proposal and the registry", () => {
  const saves = (db: Db) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposal.settings_saved")).all();
  const steward = (db: Db) => db.select().from(S.fact_stewardship).where(eq(S.fact_stewardship.fact_id, "app-uptime")).get();

  it("puts back, word for word, the choices the save before left, never the defaults worked out again", async () => {
    const s = setup();
    // Neil's save, by hand; then the RFP's lead changes, which moves the contact's default.
    await run(s.db, "proposal_save_choices", NEIL, { rfp_id: s.rfp_id, cover: "full_bleed", fields: { buyer_name: "Jordan Rivera" } });
    const neils = saves(s.db)[0].metadata.choices;
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "proposal_save_choices", asAsk, { rfp_id: s.rfp_id, fields: { buyer_name: "Dana Ruiz" } });
    await run(s.db, "proposal_save_choices", asAsk, { rfp_id: s.rfp_id, answers: "approved" });
    // Each save keeps what Neil chose and changes only what it names.
    expect(saves(s.db).at(-1)!.metadata.choices).toMatchObject({ cover: "full_bleed", answers: "approved", fields: { buyer_name: "Dana Ruiz" } });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, reversed: ["Saved the branded proposal's details"] });
    const after = saves(s.db);
    expect(after).toHaveLength(5);
    expect(after.at(-1)!.metadata.choices).toEqual(neils);
    expect(after.at(-1)).toMatchObject({ reason: "Undo this turn in Ask put this back.", metadata: { reverses: after[1].event_id } });
  });

  it("leaves the details someone saved since, as they left them", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "proposal_save_choices", asAsk, { rfp_id: s.rfp_id, fields: { buyer_name: "Dana Ruiz" } });
    await run(s.db, "proposal_save_choices", NEIL, { rfp_id: s.rfp_id, fields: { buyer_name: "Jordan Rivera" } });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({
      ok: false,
      code: "moved_on",
      kept: [{ what: "Saved the branded proposal's details", why: "The proposal's details were saved again since, so they stay as they are now." }],
    });
    expect(saves(s.db)).toHaveLength(2);
  });

  it("takes away a fact's row it made, and leaves an owner someone has changed since", async () => {
    const s = setup();
    s.db.delete(S.fact_stewardship).run();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    const admin: Principal = { ...asAsk, role: "super_admin" };
    await run(s.db, "fact_set_owner", admin, { fact_id: "app-uptime", owner_id: "p-walt", backup_id: null, review_every_days: null });
    expect(steward(s.db)).toMatchObject({ owner_id: "p-walt", backup_id: null, review_every_days: 365 });
    expect(undoTurn(s.db, atButton("super_admin"), turn_id)).toMatchObject({ ok: true, reversed: ["Set the expert on “Uptime”"] });
    expect(steward(s.db)).toBeUndefined();

    const again = turnOf(s.db, s.rfp_id);
    await run(s.db, "fact_set_owner", { ...again.asAsk, role: "super_admin" }, { fact_id: "app-uptime", owner_id: "p-walt", backup_id: "p-neil", review_every_days: 90 });
    await run(s.db, "fact_set_owner", { ...NEIL, role: "super_admin" }, { fact_id: "app-uptime", owner_id: "p-walt", backup_id: "none", review_every_days: 90 });
    expect(undoTurn(s.db, atButton("super_admin"), again.turn_id)).toMatchObject({
      ok: false,
      code: "moved_on",
      kept: [{ what: "Set the expert on “Uptime”", why: "Who keeps “Uptime” has changed since, so it stays as it is now." }],
    });
    expect(steward(s.db)).toMatchObject({ owner_id: "p-walt", backup_id: null, review_every_days: 90 });
  });

  it("keeps the backup and the interval a call leaves out, and clears one only for \"none\"", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const admin: Principal = { ...asAsk, role: "super_admin" };
    await run(s.db, "fact_set_owner", admin, { fact_id: "app-uptime", owner_id: null, backup_id: "p-neil", review_every_days: 180 });
    expect(steward(s.db)).toMatchObject({ owner_id: "p-joana", backup_id: "p-neil", review_every_days: 180 });
    await run(s.db, "fact_set_owner", admin, { fact_id: "app-uptime", owner_id: "p-walt" });
    expect(steward(s.db)).toMatchObject({ owner_id: "p-walt", backup_id: "p-neil", review_every_days: 180 });
    await run(s.db, "fact_set_owner", admin, { fact_id: "app-uptime", owner_id: null, backup_id: "none" });
    expect(steward(s.db)).toMatchObject({ owner_id: "p-walt", backup_id: null, review_every_days: 180 });
  });
});

describe("what Undo calls a question", () => {
  it("is its label, or its place in the RFP when the RFP gave it none, as the Draft page numbers it", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Names", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const q = (ordinal: number, source_label: string | null) =>
      db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label }).returning().get().requirement_id;
    expect(answerName(db, q(3, "4.01"))).toBe("4.01");
    expect(answerName(db, q(39, null))).toBe("#40");
    expect(answerName(db, "gone")).toBe("an answer");
  });
});

describe("the background runs still writing for a turn", () => {
  it("reads the same for a page of turns at once as for each alone (Conversations' Delete)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 24 * 3600_000).toISOString();
    const job = (turn_id: string, values: Partial<typeof S.jobs.$inferInsert>) =>
      db.insert(S.jobs).values({ kind: "drafting", rfp_id, correlation_id: `j-${turn_id}`, status: "running", payload: { spend_owner: "joana.neal", via: "ask", turn_id }, started_at: now, heartbeat_at: now, ...values }).run();
    job("t-drafting", {});
    job("t-run", { kind: "extraction" });
    job("t-cancelled", { status: "cancelled" });
    job("t-finished", { status: "succeeded", finished_at: now });
    job("t-quiet", { heartbeat_at: old, started_at: old });
    const turns = ["t-drafting", "t-run", "t-cancelled", "t-finished", "t-quiet", "t-none"];
    const page = writingTurns(db, turns);
    for (const t of turns) expect(page.has(t), t).toBe(stillWriting(db, t) !== null);
    expect(page.has("t-drafting") && page.has("t-run") && !page.has("t-finished") && !page.has("t-none")).toBe(true);
    expect(writingTurns(db, [])).toEqual(new Set());
  });
});

describe("Undo this turn on an RFP's header and the expert directory", () => {
  const rfpRow = (s: Setup) => s.db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).get()!;

  it("leaves an RFP's owners someone changed since, as they left them", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "rfp_assign_owner", asAsk, { rfp_id: s.rfp_id, owner_id: "p-neil", lead_id: null, writer_id: null });
    await run(s.db, "rfp_assign_owner", NEIL, { rfp_id: s.rfp_id, owner_id: "p-walt", lead_id: null, writer_id: null });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Set the RFP's owners", why: "“WR Berkley RFP”'s owners have changed since, so they stay as they are now." }] });
    expect(rfpRow(s).opportunity_owner_id).toBe("p-walt");
  });

  it("leaves an RFP's details someone changed since, as they left them", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "rfp_save_details", { ...asAsk, role: "super_admin" }, { rfp_id: s.rfp_id, rfp_name: "WR Berkley RFP 2027" });
    await run(s.db, "rfp_save_details", { ...NEIL, role: "super_admin" }, { rfp_id: s.rfp_id, rfp_name: "WR Berkley renewal" });
    expect(undoTurn(s.db, atButton("super_admin"), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Changed the RFP's details" }] });
    expect(rfpRow(s).rfp_name).toBe("WR Berkley renewal");
  });

  it("refuses a save of the details that changes nothing, for Ask, and says so at the button", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const def = REGISTRY.rfp_save_details as unknown as ActionDef;
    s.db.update(S.rfp_opportunities).set({ entity: "TSI" }).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).run();
    expect(await runAction(def, { ...asAsk, role: "super_admin" }, { rfp_id: s.rfp_id, rfp_name: "WR Berkley RFP" }, { db: s.db })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await runAction(def, { ...NEIL, role: "super_admin" }, { rfp_id: s.rfp_id, rfp_name: "WR Berkley RFP" }, { db: s.db })).toMatchObject({ ok: true, message: "Nothing changed." });
  });

  it("leaves someone's away dates someone changed since, and a named backup someone replaced", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "person_set_away", asAsk, { person_id: "p-walt", until: "2099-01-15" });
    await run(s.db, "directory_name_person", asAsk, { domain: "claims", subject: "Medical billing", line_of_business: null, role: "backup", person_id: "p-walt" });
    await run(s.db, "person_set_away", NEIL, { person_id: "p-walt", until: "2099-02-01" });
    s.db.update(S.domain_owners).set({ effective_to: "2026-10-12T00:00:00.000Z" }).where(eq(S.domain_owners.person_id, "p-walt")).run();
    const undone = undoTurn(s.db, atButton(), turn_id);
    expect(undone).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Named Walt Okafor the backup for Medical billing", why: "Walt Okafor no longer covers that area, so there is nothing to take back." }, { what: "Marked Walt Okafor away through 2099-01-15" }] });
    expect(s.db.select().from(S.people).where(eq(S.people.person_id, "p-walt")).get()!.away_until).toBe("2099-02-01");
  });

  it("keeps a renamed subject area's name once another area has taken the old one", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    const admin = { ...asAsk, role: "super_admin" as const };
    await run(s.db, "area_rename", admin, { domain: "claims", subject: "Medical billing", line_of_business: null, to: "Billing and claims" });
    s.db.insert(S.domain_owners).values({ person_id: "p-walt", domain: "claims", subdomain: "Medical billing", role_type: "primary" }).run();
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Renamed “Medical billing” to “Billing and claims”", why: "Another subject area is called Medical billing now, so this one keeps its new name." }] });
    expect(s.db.select().from(S.domain_owners).where(eq(S.domain_owners.person_id, "p-neil")).get()!.subdomain).toBe("Billing and claims");
  });

  it("refuses a rename of an area that is gone, or to the name it has", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const admin = { ...asAsk, role: "super_admin" as const };
    const rename = REGISTRY.area_rename as unknown as ActionDef;
    expect(await runAction(rename, admin, { domain: "claims", subject: "Dental", line_of_business: null, to: "Teeth" }, { db: s.db })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("is not on People any more") });
    expect(await runAction(rename, admin, { domain: "claims", subject: "Medical billing", line_of_business: null, to: "Medical billing" }, { db: s.db })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await runAction(rename, asAsk, { domain: "claims", subject: "Medical billing", line_of_business: null, to: "Billing" }, { db: s.db })).toMatchObject({ ok: false, code: "not_allowed" });
  });

  it("refuses a person who is not on People, before anything is written", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const before = rfpRow(s);
    expect(await runAction(REGISTRY.rfp_assign_owner as unknown as ActionDef, asAsk, { rfp_id: s.rfp_id, owner_id: "p-nobody" }, { db: s.db })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(rfpRow(s)).toEqual(before);
  });
});

describe("Undo this turn on Files and checks", () => {
  const NEIL_HANDLES = (s: Setup) => run(s.db, "package_missing_handle", NEIL, { rfp_id: s.rfp_id, item: "Pricing form", note: "Found it." });

  it("leaves an item someone handled or reopened since, as they left it", async () => {
    const s = setup();
    packageFiles(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_missing_handle", asAsk, { rfp_id: s.rfp_id, item: "Signed addenda" });
    await run(s.db, "package_missing_reopen", NEIL, { rfp_id: s.rfp_id, item: "Signed addenda" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Marked “Signed addenda” handled", why: "“Signed addenda” has changed since, so it stays as it is now." }] });
  });

  it("puts a reopened item back as its handler left it, and leaves one handled again since", async () => {
    const s = setup();
    packageFiles(s);
    await NEIL_HANDLES(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_missing_reopen", asAsk, { rfp_id: s.rfp_id, item: "No pricing form came with the RFP." });
    await NEIL_HANDLES(s);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ why: "“Pricing form” has changed since, so it stays as it is now." }] });
  });

  it("leaves a file someone corrected since, and lets the inventory type a field Undo put back", async () => {
    const s = setup();
    packageFiles(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_file_correct", asAsk, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "addendum" });
    expect(corrections(s.db, s.rfp_id).get("pi-rfp")?.fields.has("document_type")).toBe(true);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true, reversed: ["Corrected “RFP.pdf”"] });
    expect(corrections(s.db, s.rfp_id).get("pi-rfp")).toBeUndefined();

    const again = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_file_correct", again.asAsk, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "addendum" });
    await run(s.db, "package_file_correct", NEIL, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "terms", version_status: "current", required_for_response: false, requirements_source: null });
    expect(undoTurn(s.db, atButton(), again.turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ why: "“RFP.pdf” has changed since, so it stays as it is now." }] });
  });

  it("puts a file's kind and year back, and leaves a year someone changed since", async () => {
    const s = setup();
    packageFiles(s);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_file_correct", asAsk, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "earlier_round", round: 2022 });
    expect(roundOf(s.db, s.rfp_id, "pi-rfp")).toBe(2022);
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: true });
    expect(roundOf(s.db, s.rfp_id, "pi-rfp")).toBeNull();
    expect(s.db.select().from(S.package_items).where(eq(S.package_items.package_item_id, "pi-rfp")).get()).toMatchObject({ document_type: "solicitation", version_status: "current" });

    const again = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_file_correct", again.asAsk, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "earlier_round", round: 2022 });
    await run(s.db, "package_file_correct", NEIL, { rfp_id: s.rfp_id, package_item_id: "pi-rfp", round: 2021 });
    expect(undoTurn(s.db, atButton(), again.turn_id)).toMatchObject({ ok: false, code: "moved_on" });
    expect(roundOf(s.db, s.rfp_id, "pi-rfp")).toBe(2021);
  });

  it("leaves the submission method someone set since", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "package_set_method", asAsk, { rfp_id: s.rfp_id, method: "email" });
    await run(s.db, "package_set_method", NEIL, { rfp_id: s.rfp_id, method: "hard_copy" });
    expect(undoTurn(s.db, atButton(), turn_id)).toMatchObject({ ok: false, code: "moved_on", kept: [{ what: "Said how the RFP is submitted", why: "The RFP's details have changed since, so they stay as they are now." }] });
  });

  it("refuses an act that would change nothing, before it runs", async () => {
    const s = setup();
    packageFiles(s);
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const act = (name: keyof typeof REGISTRY, input: unknown) => runAction(REGISTRY[name] as unknown as ActionDef, asAsk, input, { db: s.db });
    expect(await act("package_missing_reopen", { rfp_id: s.rfp_id, item: "Pricing form" })).toMatchObject({ ok: false, message: "That item is still on the Suspected missing list." });
    expect(await act("package_missing_handle", { rfp_id: s.rfp_id, item: "A bond form" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await act("package_file_correct", { rfp_id: s.rfp_id, package_item_id: "pi-rfp", document_type: "solicitation" })).toMatchObject({ ok: false, message: "Nothing was changed: that file already reads that way. Say what should be different." });
  });
});
