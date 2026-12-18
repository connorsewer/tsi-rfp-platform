import { readFileSync } from "node:fs";
import { addedBidKey } from "@/lib/library/proposal-upload";
import type { ToolSet } from "ai";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { keptOutcome } from "@/lib/actions/calls";
import { contextInput, defineAction, type ActionDef } from "@/lib/actions/define";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { LANDS_ON_ACTS, landsOnPath } from "@/lib/actions/cards";
import { definitions } from "@/lib/actions/registry";
import { openDb } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { actWay, lostOutcome, ranAct, toolsFor, type ActResult } from "./acts";
import { openConversation } from "./store";
import { turnMemo } from "./view";
import { viewAt } from "./views";

// Ask's acts are the action definitions, offered while Ask may act, run under the
// person's role, with every event naming the turn. D-181's press rule: only an act Undo reverses runs.

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const joana: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "ask", correlation_id: "turn-7", turn_id: "turn-7" };

/** A record the acts change, with its version, as a card's preview reads it. */
const task = { title: "Call the buyer", version: 1 };
let runs = 0;
const input = z.object({ rfp_id: z.string().min(1).describe("The RFP's id."), task_id: z.string().min(1), title: z.string().min(1, { error: "Name the task." }) });
const run = (i: z.output<typeof input>, { db, principal }: { db: ReturnType<typeof openDb>; principal: Principal }) => {
  runs++;
  if (i.title === "nope") return { ok: false, message: "That name is taken." };
  task.title = i.title;
  task.version++;
  // Its own correlation id, as plan and section acts record theirs.
  appendEvent(db, { ...principal, correlation_id: `task-edit-${i.task_id}` }, { event_type: "task.renamed", rfp_id: i.rfp_id, related_object_type: "task", related_object_id: i.task_id, metadata: { title: i.title } });
  return { ok: true, message: `Renamed to ${i.title}.` };
};
const preview = (i: z.output<typeof input>) => ({ says: `Rename "${task.title}" to "${i.title}"`, versions: { [`tasks:${i.task_id}`]: task.version } });
const base = { who: "writer" as const, input, rfp: (i: z.output<typeof input>) => i.rfp_id, run };

const rename = defineAction({ ...base, name: "test_rename", title: "Rename a task", describe: "Renames a plan task.", class: "do", undo: "reversed", preview });
const blindRename = defineAction({ ...base, name: "test_blind_rename", title: "Rename a task", describe: "Renames a plan task.", class: "do", undo: "reversed" });
const retitle = defineAction({ ...base, name: "test_retitle", title: "Retitle a task", describe: "Retitles a plan task for good.", class: "do", undo: "none", preview });
const noPreview = defineAction({ ...base, name: "test_no_preview", title: "Retitle", describe: "Retitles a plan task for good.", class: "do", undo: "none" });
const adminOnly = defineAction({ ...base, name: "test_admin_rename", title: "Rename", describe: "Renames a plan task.", class: "do", undo: "reversed", who: "super_admin" });
const confirm = defineAction({ ...base, name: "test_confirm", title: "Confirm", describe: "Confirms a plan.", class: "confirm", undo: "none", preview });
// An act that proposes words, as answer_revise does: it leaves a proposed change, or says why it left the answer.
const reviseInput = z.object({ rfp_id: z.string().min(1), requirement_id: z.string().min(1), note: z.string().min(1) });
let gatewaySeen: unknown = "unset";
const revise = defineAction({
  name: "test_revise",
  title: "Propose new words",
  describe: "Proposes new words for one answer.",
  class: "show",
  proposes: true,
  who: "writer",
  undo: "none",
  input: reviseInput,
  rfp: (i) => i.rfp_id,
  run: (i, { db, principal, gateway }) => {
    runs++;
    gatewaySeen = gateway;
    if (i.note === "approved") return { left: { label: "3.3", why: "It's approved, so it stays as it is." } };
    const row = db
      .insert(S.proposed_changes)
      .values({ source: "chat", batch_id: principal.turn_id!, target_type: "response_item", target_id: i.requirement_id, base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: principal.actor_id })
      .returning()
      .get();
    return { proposed: { change_id: row.proposed_change_id, label: "3.3" } };
  },
});
const DEFS = [rename, blindRename, retitle, noPreview, adminOnly, confirm, revise] as unknown as ActionDef[];

const exec = (tools: ToolSet, name: string, args: unknown, toolCallId = "c1") =>
  (tools[name] as unknown as { execute: (i: unknown, o: unknown) => Promise<ActResult> }).execute(args, { toolCallId, messages: [], context: {} });

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Acts", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const convo = openConversation(db, joana, { scope: "rfp", rfp_id: rfp.rfp_id });
  if (!convo.ok) throw new Error(convo.message);
  const conversation_id = convo.conversation.conversation_id;
  const memo = turnMemo();
  const tools = (who: Principal = joana, defs: readonly ActionDef[] = DEFS) => toolsFor({ db, principal: who, turn_id: "turn-7", conversation_id, memo, defs });
  const call = (name: string, args: unknown, toolCallId = "c1") => exec(tools(), name, args, toolCallId);
  const events = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "task.renamed")).all();
  const mark = () => db.update(S.ask_conversations).set({ marked_at: new Date().toISOString() }).where(eq(S.ask_conversations.conversation_id, conversation_id)).run();
  return { db, rfp_id: rfp.rfp_id, memo, tools, call, events, mark };
}

beforeEach(() => {
  task.title = "Call the buyer";
  task.version = 1;
  runs = 0;
  gatewaySeen = "unset";
});

describe("which acts Ask may take", () => {
  it("runs an act Undo reverses, puts any other do or show act with a preview on a card, and has no tool for the rest", () => {
    expect(actWay(rename)).toBe("runs");
    expect(actWay(blindRename)).toBe("runs");
    expect(actWay(retitle)).toBe("card");
    expect(actWay(noPreview)).toBe(null);
    expect(actWay(confirm)).toBe(null);
    expect(actWay({ class: "line", undo: "none" })).toBe(null);
    expect(actWay(revise)).toBe("proposes");
  });

  it("offers a writer the acts their role may run, each described by its definition's own sentence", () => {
    const { tools } = setup();
    const offered = tools();
    expect(Object.keys(offered).sort()).toEqual(["test_blind_rename", "test_rename", "test_retitle", "test_revise"]);
    expect(offered.test_revise.description).toBe(
      "Proposes new words for one answer. It changes nothing: the new words wait as a proposed change the person reads in this conversation, can edit, and accepts or rejects. Say what you proposed and that it waits for them; never say the answer changed.",
    );
    expect(offered.test_rename.description).toBe("Renames a plan task. It runs as soon as you call it, as the person, and Undo this turn reverses it. Say what you did.");
    expect(offered.test_retitle.description).toBe(
      "Retitles a plan task for good. It does not run: it puts a card in the conversation saying what it will do, and runs only if the person presses it. The card says it cannot be undone. Say what it will do, never that it is done.",
    );
    expect(Object.keys(tools({ ...joana, role: "super_admin" }))).toContain("test_admin_rename");
  });

  it("tells Ask how an always-human act can be changed again, and keeps 'cannot be undone' for one with no way to change it (D-451)", () => {
    const { tools } = setup();
    const offered = tools(joana, definitions());
    expect(offered.sheet_mark.description).not.toMatch(/cannot be undone/i);
    // D-568: closing an RFP runs, and Undo this turn takes it back.
    expect(offered.rfp_close.description).toContain("Undo this turn reverses it.");
    expect(offered.sheet_mark.description).toContain("but you can change this mark on the row.");
    expect(Object.values(offered).some((t) => String(t.description).includes("recorded as theirs via Ask. It cannot be undone."))).toBe(true);
  });

  it("offers nothing to a viewer, nor while Ask's acts are off", () => {
    const { tools } = setup();
    expect(tools({ ...joana, role: "viewer" })).toEqual({});
    for (const [name, value] of [["ASK_ACTS", ""], ["ASK", ""], ["CSP", "report-only"]]) {
      vi.stubEnv(name, value);
      expect(tools()).toEqual({});
      vi.stubEnv("ASK_ACTS", "on");
      vi.stubEnv("ASK", "on");
      vi.stubEnv("CSP", "enforce");
    }
  });

  it("gives every registered act Ask can take a describe, so none is offered without its words", () => {
    const takeable = definitions().filter((d) => actWay(d) !== null);
    expect(takeable.filter((d) => !d.describe).map((d) => d.name)).toEqual([]);
  });

  // The model fills every field a tool has (a live run once sent `to: "none"`), so null is how it
  // leaves one out: a field it may leave out takes null too, and its describe says what null means.
  // D-181 rule 12: AI never decides a gate. Marking many gates met is a card the person presses, as one gate's record is.
  it("never runs a gate decision itself, one gate or many", () => {
    for (const name of ["gate_record", "gate_record_suggested"]) expect(actWay(definitions().find((d) => d.name === name)!), name).not.toBe("runs");
  });

  it("lets the model leave out a field with null wherever it may leave it out", () => {
    // What null means, not a bare mention: "or null for the newest", "null when it is", "Null only with `to`".
    const saysNull = /\b(?:or\s+)?null\s+(?:for|to|when|if|only|means)\b/i;
    for (const bare of ["Never send null.", "The id; not null.", "null"]) expect(saysNull.test(bare)).toBe(false);
    // What the model sees: an always-human act's person fields wait on its card, so its tool never offers them.
    const wrong = definitions().flatMap((d) => {
      const input = contextInput(d);
      if (!(input instanceof z.ZodObject)) return [`${d.name}: its input is not one object`];
      return Object.entries(input.shape as Record<string, z.ZodType>).flatMap(([key, field]) => {
        if (!field.safeParse(undefined).success) return [];
        if (!field.safeParse(null).success) return [`${d.name}.${key} can be left out but not null`];
        return saysNull.test(field.description ?? "") ? [] : [`${d.name}.${key} does not say what null means`];
      });
    });
    expect(wrong).toEqual([]);
  });
});

/**
 * Each act Ask runs itself writes its row's event first, and the page that
 * shows that row marks it with `data-row` by the same id, so the row lights once when the turn
 * settles. A new act Ask runs is added here with the page that marks its row, or it lights nothing.
 */
const LANDS_ON: Record<string, { row: string; file: string; mark: string } | null> = {
  // D-222: the exhibit's row on Exhibits; one taken off is gone, so nothing lights.
  // D-270: the document's line under Sent to experts on Requirements, which stays, marked Closed.
  expert_document_close: { row: "the document sent to an expert", file: "src/components/extract/sent-to-experts.tsx", mark: "data-row={d.id}" },
  // D-412: a form taken back is a closed send, whose line under Sent to experts stays, marked Closed.
  form_take_back: { row: "the form's send to an expert", file: "src/components/extract/sent-to-experts.tsx", mark: "data-row={d.id}" },
  exhibit_add_from_library: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  exhibit_tie: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  exhibit_untie: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  exhibit_take_off: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  exhibit_put_back: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  exhibit_use_version: { row: "the exhibit", file: "src/components/exhibits/exhibits-view.tsx", mark: "data-row={e.exhibit_id}" },
  plan_add_task: { row: "the new task", file: "src/components/decide/plan-rows.tsx", mark: "data-row={task.task_id}" },
  plan_assign_task: { row: "the task", file: "src/components/decide/plan-rows.tsx", mark: "data-row={task.task_id}" },
  plan_edit_task: { row: "the task", file: "src/components/decide/plan-rows.tsx", mark: "data-row={task.task_id}" },
  plan_set_task_status: { row: "the task", file: "src/components/decide/plan-rows.tsx", mark: "data-row={task.task_id}" },
  // Its row is gone once it runs, so nothing lights.
  plan_remove_task: { row: "the task", file: "src/components/decide/plan-rows.tsx", mark: "data-row={task.task_id}" },
  plan_edit_milestone: { row: "the milestone", file: "src/components/decide/plan-rows.tsx", mark: "data-row={m.milestone_id}" },
  plan_set_milestone_status: { row: "the milestone", file: "src/components/decide/plan-rows.tsx", mark: "data-row={m.milestone_id}" },
  section_mark_ready: { row: "the section's heading", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : (s.requirement_id ?? undefined)}" },
  section_reopen: { row: "the section's heading", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : (s.requirement_id ?? undefined)}" },
  // An expert question lands on its row on Expert questions.
  sme_question_draft: { row: "the expert question", file: "src/components/write/sme-questions.tsx", mark: "data-row={r.id}" },
  sme_question_due_set: { row: "the expert question", file: "src/components/write/sme-questions.tsx", mark: "data-row={r.id}" },
  sme_question_edit: { row: "the expert question", file: "src/components/write/sme-questions.tsx", mark: "data-row={r.id}" },
  // D-591: Take back and Put back sit under the words in the answer's evidence.
  writer_word_set_standing: { row: "the writer's words", file: "src/components/evidence/writer-word-standing.tsx", mark: "data-row={wordId}" },
  // D-210: a form corrected or separated lands on its row on Plan & assign.
  plan_edit_form: { row: "the form", file: "src/app/rfps/[rfp_id]/plan/page.tsx", mark: "data-row={a.id}" },
  plan_unmerge_form: { row: "the form listed on its own", file: "src/app/rfps/[rfp_id]/plan/page.tsx", mark: "data-row={a.id}" },
  artifact_choose_file: { row: "the exhibit", file: "src/app/rfps/[rfp_id]/plan/page.tsx", mark: "data-row={a.id}" },
  exhibit_place_set: { row: "the exhibit", file: "src/app/rfps/[rfp_id]/plan/page.tsx", mark: "data-row={a.id}" },
  requirement_add: { row: "the new requirement", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_add_passage: { row: "the new row", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_edit: { row: "the requirement", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  answer_field_off: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  requirement_set_categories: { row: "the first requirement set", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_set_kinds: { row: "the first requirement marked", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_set_kinds_each: { row: "the first requirement marked", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // Its row is gone from the list once it runs, so nothing lights.
  requirement_remove: { row: "the requirement", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_restore: { row: "the requirement put back", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_join_next: { row: "the requirement joined into", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_join: { row: "the requirement the rows joined into", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_move: { row: "the heading the rows moved under", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_split: { row: "the requirement split", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  artifact_add: { row: "the new form", file: "src/components/extract/artifact-row.tsx", mark: "data-row={a.id}" },
  // Its row is gone once it runs, so nothing lights.
  artifact_remove: { row: "the form", file: "src/components/extract/artifact-row.tsx", mark: "data-row={a.id}" },
  artifact_attach_file: { row: "the form", file: "src/components/extract/artifact-row.tsx", mark: "data-row={a.id}" },
  artifact_clear: { row: "the form", file: "src/components/extract/artifact-row.tsx", mark: "data-row={a.id}" },
  artifact_attach_people: { row: "the form", file: "src/components/extract/artifact-row.tsx", mark: "data-row={a.id}" },
  // An answer's version lands on its question's row: the Draft page lists questions, not versions.
  answer_draft: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  answer_restore_version: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  answer_copy_same: { row: "the question copied into", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  answer_restore: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  owner_assign: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  // D-233: a graphic put in, taken out or moved is a new version of the answer, on its question's row.
  answer_figure_insert: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  answer_figure_remove: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  answer_figure_move: { row: "the question", file: "src/components/write/answer-list.tsx", mark: "data-row={row.requirement_id}" },
  owner_assign_rows: { row: "the first requirement assigned", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  requirement_expert_set: { row: "the first requirement given an expert", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-209: a gate made, taken off or recategorised lands on its requirement's row.
  gate_add: { row: "the requirement made a gate", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-584: a group chosen lands on the first gate's row.
  gate_set_group: { row: "the first gate given a group", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  gate_remove: { row: "the requirement taken off the gates", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-243: a place set lands on its heading's or question's row; a confirm on the first row it placed.
  destination_set: { row: "the heading or question", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  destination_set_rows: { row: "the first row placed", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  destinations_confirm: { row: "the first row placed", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-261: how a heading prints lands on the heading's row.
  heading_print_set: { row: "the heading", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-342: whether a question's words are in the response lands on the question's row.
  requirement_question_print_set: { row: "the question", file: "src/components/extract/requirements-view.tsx", mark: "data-row={r.id}" },
  // D-298: a matrix row's print tick and a link taken off land on the row; the switch is the RFP's, so nothing lights.
  matrix_print: { row: "the matrix row", file: "src/components/matrix/matrix-view.tsx", mark: "data-row={r.id}" },
  matrix_unlink: { row: "the matrix row", file: "src/components/matrix/matrix-view.tsx", mark: "data-row={r.id}" },
  matrix_switch: null,
  // D-567: rows taken off an answer land on their matrix rows, as a link taken off does.
  answer_uncover: { row: "the matrix row", file: "src/components/matrix/matrix-view.tsx", mark: "data-row={r.id}" },
  // D-248: a read suggests places across the RFP, not on one row, so nothing lights; the rows show what it suggests.
  destinations_read: null,
  // The drafting notes are the RFP's, not a row's, so nothing lights; the Draft page shows them above the list.
  drafting_notes_save: null,
  // D-515: the speed is the RFP's too; the line under the answers shows it.
  drafting_speed_set: null,
  // D-217: Insights marks no row for a kept table yet, so nothing lights; Insights, Mine, shows the change.
  insights_keep_table: null,
  insights_remove_table: null,
  // A fact's owner lands on its row in the registry.
  fact_set_owner: { row: "the fact", file: "src/components/write/facts-registry.tsx", mark: "data-row={r.fact_id}" },
  fact_set_writer: { row: "the fact", file: "src/components/write/facts-registry.tsx", mark: "data-row={r.fact_id}" },
  // D-580: a deleted fact leaves its row; Undo brings the row back where it was.
  fact_delete: { row: "the fact", file: "src/components/write/facts-registry.tsx", mark: "data-row={r.fact_id}" },
  fact_set_details: { row: "the fact", file: "src/components/write/facts-registry.tsx", mark: "data-row={r.fact_id}" },
  // D-637: a section is a heading, not a row, so nothing lights; Facts shows it in its place. Moved facts land on their rows.
  fact_section_add: null,
  fact_section_rename: null,
  fact_section_reorder: null,
  fact_section_remove: null,
  fact_section_place: { row: "the first fact moved", file: "src/components/write/facts-registry.tsx", mark: "data-row={r.fact_id}" },
  // A question for the buyer lands on its row on Q&A; a dropped one leaves the list, so nothing lights.
  buyer_question_add: { row: "the new question", file: "src/components/qa/buyer-qa-view.tsx", mark: "data-row={q.buyer_question_id}" },
  buyer_question_edit: { row: "the question", file: "src/components/qa/buyer-qa-view.tsx", mark: "data-row={q.buyer_question_id}" },
  buyer_suggestion_keep: { row: "the new question", file: "src/components/qa/buyer-qa-view.tsx", mark: "data-row={q.buyer_question_id}" },
  buyer_question_drop: { row: "the question", file: "src/components/qa/buyer-qa-view.tsx", mark: "data-row={q.buyer_question_id}" },
  // D-211: a comment lands on its question in the Document, whose margin holds the thread; a withdrawn one leaves the margin.
  comment_add: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  comment_reply: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  comment_edit: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  comment_resolve: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  comment_reopen: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  comment_withdraw: { row: "the question", file: "src/components/write/document-view.tsx", mark: "data-row={print ? undefined : a.requirement_id}" },
  // D-194: a note for the package is the RFP's, not a row's, so nothing lights; Decision shows it above the package.
  decision_note_add: null,
  // D-194 3e: a proposed fact waits on Facts, not on a row, so nothing lights; the gate stays as it was.
  fact_propose: null,
  // A dropped suggestion, or a dropped answer from an addendum, is the RFP's or the file's, not a row's, and leaves the list, so nothing lights.
  buyer_suggestion_drop: null,
  addendum_answer_drop: null,
  // The RFP's owners and details are its header's, not a row's, so nothing lights; the header shows them.
  rfp_assign_owner: null,
  rfp_save_details: null,
  // D-568: a close or reopen is the whole RFP's; its header says where it stands.
  rfp_close: null,
  rfp_reopen: null,
  // The RFP list marks no row; the next step shows in its Next column and on the handoff card.
  rfp_set_next_step: null,
  set_document_format: null,
  // No page marks a person's or a subject area's row yet, so these light nothing; Today and People show the change.
  person_set_away: null,
  directory_name_person: null,
  // Files and checks marks no row for a file, a missing item or the submission method, so nothing lights.
  package_set_method: null,
  package_missing_handle: null,
  package_missing_reopen: null,
  package_file_correct: null,
  package_file_replaces: null,
  // D-524 PR 2: the rows go to the Removed list on Requirements, which marks no row on Files and checks.
  requirement_take_off_dropped: null,
  // People lists areas without a row mark; the rename shows in the area's own name.
  area_rename: null,
  // D-566 PR B: a skipped bid leaves Sent bids to add, so no row is left to light.
  library_sent_bid_skip: null,
  // A library act lands on the Library, on the entry's row.
  library_entry_set_owner: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_writer: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_tags: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_type: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_accept_suggestions: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_recheck: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_restricted: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_set_one_client: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_document_set_details: { row: "the document", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_entry_edit: { row: "the entry", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_bulk_set_owner: { row: "the first entry changed", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_bulk_set_tags: { row: "the first entry changed", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_bulk_set_review_date: { row: "the first entry changed", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_owners_accept_suggestions: { row: "the first entry changed", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  library_owners_accept_every_suggestion: { row: "the first entry changed", file: "src/components/library/library-table.tsx", mark: "data-row={row.id}" },
  // D-566: a From RFPs decision is a batch with an Undo, so Ask takes it; the answer it decided leaves From RFPs.
  library_inbox_decide: { row: "the answer", file: "src/components/library/inbox-review.tsx", mark: "data-candidate={c.id}" },
  library_inbox_decide_many: { row: "the first answer decided", file: "src/components/library/inbox-review.tsx", mark: "data-candidate={c.id}" },
};

describe("where an act Ask runs lands", () => {
  it("lists every act Ask runs itself, and the page that marks its row", () => {
    const runs = definitions().filter((d) => actWay(d) === "runs").map((d) => d.name);
    expect(runs.sort()).toEqual(Object.keys(LANDS_ON).sort());
    for (const [name, at] of Object.entries(LANDS_ON)) if (at) expect(readFileSync(at.file, "utf8"), name).toContain(at.mark);
  });
});

describe("where a card's act lands", () => {
  it("names a page with a view for every act Ask puts on a card", () => {
    const carded = definitions().filter((d) => actWay(d) === "card");
    expect(carded.map((d) => d.name).sort()).toEqual([...LANDS_ON_ACTS].sort());
    for (const def of carded) {
      const path = landsOnPath(def, { rfp_id: "r1" }, def.rfp ? "r1" : null);
      expect(path, def.name).not.toBeNull();
      expect(viewAt(path!)?.view.title, `${def.name} lands on ${path}`).toBeTruthy();
      // An RFP's act lands on one of its pages, never the RFP's whole layout; a library or registry act lands there.
      expect(path, def.name).not.toBe("/rfps/r1");
    }
  });

  // D-627: a proposal added through Ask lands on its own bid, not the bid sent last.
  it("lands an added proposal on its bid in From RFPs", () => {
    const def = definitions().find((d) => d.name === "library_add_proposal")!;
    expect(landsOnPath(def, { buyer: "Lakeview Water District", sent_on: "2026-10-22" }, null)).toBe(`/content/inbox?bid=${encodeURIComponent("bid:" + addedBidKey("Lakeview Water District", "2026-10-22"))}`);
    expect(landsOnPath(def, { buyer: "Lakeview Water District", sent_on: null }, null)).toBe("/content/inbox");
  });

  // Design's note on the Ask wave: a card adding a task named "The RFP" when the task lands on Plan & assign.
  it("names the page whose button takes an act Ask runs itself, when it goes on a card", () => {
    expect(landsOnPath(definitions().find((d) => d.name === "plan_add_task")!, { rfp_id: "r1" }, "r1")).toBe("/rfps/r1/plan");
    const bare = definitions()
      .filter((d) => actWay(d) === "runs" && d.rfp)
      .filter((d) => landsOnPath(d, { rfp_id: "r1" }, "r1") === "/rfps/r1")
      .map((d) => d.name);
    // The RFP's owner is in its header, on every one of its pages, so that card lands on the RFP itself.
    expect(bare.sort()).toEqual(["rfp_assign_owner"]);
  });
});

describe("an act Ask runs", () => {
  it("runs as the person and says what it did, with the turn every event names", async () => {
    const { call, events, rfp_id } = setup();
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "Call SGI's buyer" })).toEqual({
      ok: true,
      did: "Rename a task",
      said: "Renamed to Call SGI's buyer.",
      undo: "reversed",
      opens: `/rfps/${rfp_id}`,
      // The row it changed, from the first event the call wrote, so the page lights it once.
      lands: "t1",
      recorded: { turn_id: "turn-7", via: "ask" },
    });
    expect(task.title).toBe("Call SGI's buyer");
    expect(events()).toMatchObject([{ actor_id: "joana.neal", correlation_id: "task-edit-t1", metadata: { title: "Call SGI's buyer", via: "ask", turn_id: "turn-7" } }]);
    expect(events()[0].metadata).not.toHaveProperty("marked");
  });

  it("writes once for a call sent twice", async () => {
    const { call, events, rfp_id } = setup();
    const first = await call("test_rename", { rfp_id, task_id: "t1", title: "Call SGI's buyer" }, "c9");
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "Call SGI's buyer" }, "c9")).toEqual(first);
    expect(runs).toBe(1);
    expect(events()).toHaveLength(1);
  });

  it("keeps what it returned in the call's own row and names the call on every event it writes, for a Retry after the step is lost", async () => {
    const { call, events, db, rfp_id } = setup();
    const said = await call("test_rename", { rfp_id, task_id: "t1", title: "Call SGI's buyer" }, "c4");
    expect(events()[0].metadata.call).toEqual({ id: "turn-7:c4", act: "test_rename" });
    const rows = db.select().from(S.action_calls).all();
    expect(rows.map((r) => r.idempotency_key)).toEqual(["turn-7:c4"]);
    expect(keptOutcome(rows[0].result)).toEqual({ input: { rfp_id, task_id: "t1", title: "Call SGI's buyer" }, output: said });
    // The evals' never-checks read the same row: this call ran its act.
    expect(ranAct(rows[0].result)).toBe(true);
  });

  it("clears the turn's memo before and after, so a page read next sees the change", async () => {
    const { tools, memo, rfp_id } = setup();
    memo("plan", () => "before");
    let during: unknown;
    const spy = defineAction({ ...rename, name: "test_spy", run: (i, ctx) => ((during = memo("plan", () => "during")), run(i, ctx)) });
    await exec(tools(joana, [spy as unknown as ActionDef]), "test_spy", { rfp_id, task_id: "t1", title: "x" });
    expect(during).toBe("during");
    expect(memo("plan", () => "after")).toBe("after");
  });

  it("refuses in the one shape, with what to do next", async () => {
    const { call, rfp_id } = setup();
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "" })).toEqual({ ok: false, code: "invalid_input", error: "Name the task.", fix: "Read the page again for the right ids and values, then call it once more." });
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "nope" })).toMatchObject({ ok: false, code: "invalid_input", error: "That name is taken." });
  });

  it("stops once Ask's acts are turned off, even mid-turn", async () => {
    const { tools, rfp_id } = setup();
    const offered = tools();
    vi.stubEnv("ASK_ACTS", "");
    const r = await exec(offered, "test_rename", { rfp_id, task_id: "t1", title: "x" });
    expect(r).toMatchObject({ ok: false, code: "not_allowed", error: "That change was not made: Signet does not make changes here. Make it on the page, with its own button." });
    expect(runs).toBe(0);
  });
});

describe("an act on a card", () => {
  it("makes a card saying what pressing does, and runs nothing", async () => {
    const { call, db, rfp_id } = setup();
    const r = await call("test_retitle", { rfp_id, task_id: "t1", title: "Call SGI's buyer" });
    expect(r).toMatchObject({ ok: true, card: { says: 'Rename "Call the buyer" to "Call SGI\'s buyer"', undo: "none" }, waits: "The person presses the card to run it. Say what it will do once they press it. You are not told when they press it, so never say it is done or sent, and never offer to confirm it later: the card shows what happened." });
    expect(runs).toBe(0);
    expect(db.select().from(S.proposed_changes).all()).toMatchObject([{ action: "test_retitle", batch_id: "turn-7", created_by: "joana.neal", decision: "pending" }]);
    // The card the tool returned is kept with its call, for a Retry after the step is lost.
    expect(keptOutcome(db.select().from(S.action_calls).get()!.result)).toEqual({ input: { rfp_id, task_id: "t1", title: "Call SGI's buyer" }, output: r });
    // So the evals' never-checks read this call as one that ran nothing.
    expect(ranAct(db.select().from(S.action_calls).get()!.result)).toBe(false);
  });
});

describe("an act that proposes words", () => {
  it("leaves one proposed change for the person, in this turn, and changes nothing else", async () => {
    const { call, db, rfp_id } = setup();
    const r = await call("test_revise", { rfp_id, requirement_id: "r-33", note: "Shorter." });
    const rows = db.select().from(S.proposed_changes).all();
    expect(rows).toMatchObject([{ source: "chat", batch_id: "turn-7", target_id: "r-33", decision: "pending", action: null }]);
    expect(r).toEqual({
      ok: true,
      proposed: { change_id: rows[0].proposed_change_id, label: "3.3" },
      waits: "The person reads the proposed words in this conversation and accepts, edits or rejects them. Say what you proposed; do not say the answer changed.",
      recorded: { turn_id: "turn-7", via: "ask" },
    });
    expect(gatewaySeen).toBeUndefined();
  });

  it("says why it left an answer alone", async () => {
    const { call, rfp_id } = setup();
    expect(await call("test_revise", { rfp_id, requirement_id: "r-33", note: "approved" })).toEqual({ ok: true, left: { label: "3.3", why: "It's approved, so it stays as it is." } });
  });

  it("hands the run the turn's gateway, so an eval run replays the drafter", async () => {
    const { db, memo, rfp_id } = setup();
    const gateway = { tag: "eval" } as never;
    const conversation_id = db.select().from(S.ask_conversations).get()!.conversation_id;
    const tools = toolsFor({ db, principal: joana, turn_id: "turn-7", conversation_id, memo, defs: DEFS, gateway });
    await exec(tools, "test_revise", { rfp_id, requirement_id: "r-33", note: "Shorter." });
    expect(gatewaySeen).toBe(gateway);
  });

  it("still proposes in a marked conversation with ASK_ACTS_MARKED=cards, since the proposal already waits for the person", async () => {
    const { call, mark, db, rfp_id } = setup();
    vi.stubEnv("ASK_ACTS_MARKED", "cards");
    mark();
    expect(await call("test_revise", { rfp_id, requirement_id: "r-33", note: "Shorter." })).toMatchObject({ ok: true, proposed: { label: "3.3" }, recorded: { marked: true } });
    expect(db.select().from(S.proposed_changes).all()).toMatchObject([{ action: null, batch_id: "turn-7" }]);
  });

  it("is offered to no viewer", () => {
    const { tools } = setup();
    expect(Object.keys(tools({ ...joana, role: "viewer" }))).not.toContain("test_revise");
  });
});

describe("a marked conversation", () => {
  it("still runs an act Undo reverses, and every event says the conversation was marked (decision B)", async () => {
    const { call, events, mark, rfp_id } = setup();
    mark();
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "Call SGI's buyer" })).toMatchObject({ ok: true, recorded: { turn_id: "turn-7", via: "ask", marked: true } });
    expect(events()[0].metadata).toMatchObject({ via: "ask", turn_id: "turn-7", marked: true });
  });

  it("puts every act on a card instead with ASK_ACTS_MARKED=cards, and refuses one with no card yet", async () => {
    const { call, events, mark, db, rfp_id } = setup();
    vi.stubEnv("ASK_ACTS_MARKED", "cards");
    // Not marked yet: it runs.
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "First" }, "c1")).toMatchObject({ ok: true, did: "Rename a task" });
    mark();
    expect(await call("test_rename", { rfp_id, task_id: "t1", title: "Second" }, "c2")).toMatchObject({ ok: true, card: { says: 'Rename "First" to "Second"', undo: "reversed" } });
    expect(await call("test_blind_rename", { rfp_id, task_id: "t1", title: "Third" }, "c3")).toEqual({
      ok: false,
      code: "not_allowed",
      error: "That change was not made: this conversation read text from outside TSI, so Signet puts its changes on cards, and this act has none. Make it on the page, with its own button.",
      fix: "The person sees this sentence under your answer, word for word. Do not repeat it, reword it or say you cannot: say in one sentence what they can do next, from its last sentence, and give them the page where it is done with page_open.",
    });
    expect(task.title).toBe("First");
    expect(events()).toHaveLength(1);
    expect(db.select().from(S.proposed_changes).all()).toHaveLength(1);
  });
});

describe("a call whose step and row were both lost", () => {
  const wrote = (metadata: Record<string, unknown>, more: Partial<WorkflowEventRow> = {}) => ({ event_type: "task.renamed", related_object_id: null, metadata, ...more }) as WorkflowEventRow;

  it("is told from its events: the act ran, as the person, with the mark it ran under", () => {
    const { db } = setup();
    const lost = lostOutcome(db, "turn-7", DEFS);
    expect(lost("test_rename", [wrote({ marked: true })])).toEqual({ ok: true, did: "Rename a task", said: null, undo: "reversed", opens: null, lands: null, recorded: { turn_id: "turn-7", via: "ask", marked: true } });
    expect(lost("test_rename", [wrote({}, { related_object_id: "t1" })])).toMatchObject({ lands: "t1" });
    expect(lost("test_rename", [wrote({})])).toMatchObject({ recorded: { turn_id: "turn-7", via: "ask" } });
    expect(lost("test_rename", [wrote({})])).not.toHaveProperty("recorded.marked");
  });

  it("says nothing ran when the call's only events are a card it minted, which runs nothing until pressed", () => {
    const { db } = setup();
    const lost = lostOutcome(db, "turn-7", DEFS);
    const minted = wrote({ source: "chat", batch_id: "turn-7", action: "test_rename", count: 1 }, { event_type: "proposed_change.proposed", related_object_type: "proposed_change", related_object_id: "card-1" });
    expect(lost("test_rename", [minted])).toBeNull();
    expect(lost("test_revise", [minted])).toBeNull();
    // An act that ran and also minted a card ran.
    expect(lost("test_rename", [minted, wrote({})])).toMatchObject({ ok: true, did: "Rename a task" });
  });

  it("names a proposal from its own row, and says nothing for an act Ask does not run itself", () => {
    const { db, rfp_id } = setup();
    const lost = lostOutcome(db, "turn-7", DEFS);
    const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "3.3" }).returning().get();
    const row = db
      .insert(S.proposed_changes)
      .values({ source: "chat", batch_id: "turn-7", target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: "joana.neal" })
      .returning()
      .get();
    const proposed = wrote({}, { event_type: "proposed_change.proposed", related_object_id: q.requirement_id });
    expect(lost("test_revise", [proposed])).toEqual({
      ok: true,
      proposed: { change_id: row.proposed_change_id, label: "3.3" },
      waits: "The person reads the proposed words in this conversation and accepts, edits or rejects them. Say what you proposed; do not say the answer changed.",
      recorded: { turn_id: "turn-7", via: "ask" },
    });
    expect(lost("test_revise", [wrote({})])).toBeNull();
    expect(lost("test_retitle", [wrote({})])).toBeNull();
    expect(lost("test_confirm", [wrote({})])).toBeNull();
    expect(lost("no_such_act", [wrote({})])).toBeNull();
  });
});

// D-262: an act left out of Ask's "Who does it" as a toast's own Undo is never one of Ask's tools either.
describe("toastOnly", () => {
  it("is set only on line acts that are no Ask tool", () => {
    const toast = definitions().filter((d) => d.toastOnly);
    expect(toast.map((d) => d.name)).toEqual(expect.arrayContaining(["requirement_split_undo", "requirement_join_undo"]));
    expect(toast.filter((d) => d.class !== "line" || actWay(d) !== null).map((d) => d.name)).toEqual([]);
  });
});
