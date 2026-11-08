import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { extracted_fields, requirements, response_items, sme_questions } from "@/lib/domain/schema";
import { label } from "@/lib/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { checkAnswer, checkInBackground } from "@/lib/draft/check-answer";
import { DRAFTING_KIND, draftAll, estimatedDraftCostUsd, latestDraftingJob, requirementsNeedingDraft, stopDrafting } from "@/lib/draft/batch";
import { closedRefusal, currentDraft, draftingRefusal, draftResponse } from "@/lib/draft/draft";
import { personNote, revisionNotes } from "@/lib/draft/revise";
import { confirmField } from "@/lib/extract/confirm";
import { isJobLive, runDetached, startJob } from "@/lib/extract/jobs";
import { askLibrary } from "@/lib/library/ask";
import { editResponse, writeResponse } from "@/lib/review/states";
import { draftSmeQuestion, recordAnswer } from "@/lib/review/sme";
import { assignQuestionOwners } from "@/lib/write/owners";
import { define, untrusted, type Op } from "./ops";
import { agentSpendToday } from "./spend";
import { fileRequest, requestsFor } from "./requests";
import { AGENT_REQUEST_KIND, type SME_QUESTION_STATUS } from "@/lib/domain/enums";
import { chargeFields, currentCharge } from "@/lib/domain/charge";
import { listHold } from "@/lib/extract/list-gate";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * Work and propose ops. Each wraps the same library function the app's own
 * server action calls, so an agent's draft or edit is the same row a person's would be.
 * Every one takes `dry_run`, which says what would happen and changes nothing.
 */

const dryRun = z.boolean().optional().describe("Say what would happen without doing it.");

/** A reply is recorded only on a question a person approved and sent: it is awaiting the expert, or overdue. */
const TAKES_A_REPLY: ReadonlySet<(typeof SME_QUESTION_STATUS)[number]> = new Set(["approved_for_dispatch", "awaiting_response", "overdue"]);

/**
 * How an agent's own write is logged: not as a person, and under the call's correlation id. The
 * agent kind is "integration", as for the requests it files (./requests.ts); ACTOR_TYPE has no "agent".
 */
const asAgent = (correlation_id: string) => ({ actor_type: "integration" as const, correlation_id });

function requirementRow(db: Parameters<Op["run"]>[0]["db"], requirement_id: string) {
  return db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
}

export const WORK_OPS: Op[] = [
  define({
    name: "draft_answer",
    title: "Draft one answer",
    description:
      "Drafts an answer to one question from the library's trusted answers, then reads every claim back against the sources it cites. Costs about $0.01. The draft waits for a person to approve it.",
    kind: "work",
    input: { requirement_id: z.string(), dry_run: dryRun },
    run: async ({ db, gateway, correlation_id }, { requirement_id, dry_run }) => {
      const req = requirementRow(db, requirement_id);
      if (!req) return { error: `No question ${requirement_id}.` };
      const refusal = draftingRefusal(db, req.rfp_id) ?? (currentDraft(db, requirement_id) ? null : listHold(db, req.rfp_id, requirement_id));
      if (refusal) return { error: refusal };
      const existing = currentDraft(db, requirement_id);
      if (dry_run) return { would: "draft", requirement_id, existing_version: existing?.version ?? null, estimated_usd: 0.013 };
      const drafted = await draftResponse(db, gateway, { rfp_id: req.rfp_id, requirement_id, correlation_id });
      if (drafted.status !== "ok" || !drafted.response_item) return { drafted: false, status: drafted.status, reason: drafted.reason ?? "No draft." };
      // The whole set of checks, so the version can be approved.
      const check = await checkAnswer(db, gateway, drafted.response_item.response_item_id, correlation_id);
      return {
        drafted: true,
        response_item_id: drafted.response_item.response_item_id,
        version: drafted.response_item.version,
        text: drafted.response_item.response_text,
        claims: drafted.response_item.claims.length,
        citation_flags: check.citations.flags,
        governance_flags: check.governance.flags,
      };
    },
  }),
  define({
    name: "revise_answer",
    title: "Revise an answer with a note",
    description:
      "Writes the next version of an answer as it stands, changing only what the notes ask: a reviewer's send-back reason, expert and buyer replies recorded since, the character limit, and your own note. Same sources and citations where they still hold; the checks run after. Costs about $0.01. The earlier version stays, and the new one waits for a person to approve it.",
    kind: "work",
    input: {
      requirement_id: z.string(),
      note: z.string().max(1500).optional().describe("Your own direction, in a sentence or two: what to change and why."),
      dry_run: dryRun,
    },
    run: async ({ db, gateway, agent, correlation_id }, { requirement_id, note, dry_run }) => {
      const req = requirementRow(db, requirement_id);
      if (!req) return { error: `No question ${requirement_id}.` };
      const refusal = draftingRefusal(db, req.rfp_id);
      if (refusal) return { error: refusal };
      const current = currentDraft(db, requirement_id);
      if (!current) return { error: "There is no answer to revise yet. Draft it with draft_answer." };
      const typed = note ? personNote(note, agent.actor_id) : null;
      const notes = [...revisionNotes(db, requirement_id), ...(typed ? [typed] : [])];
      if (!notes.length) return { error: "Nothing on this answer asks for a change. Say what to change with note." };
      // What each note asks, as the drafter will read it. Replies and send-backs are other people's words.
      const asks = notes.map((n) => ({ kind: n.kind, text: n.kind === "person" ? n.text : untrusted(n.text, n.kind === "buyer_answer" ? "buyer" : "record") }));
      if (dry_run) return { would: "revise", requirement_id, from_version: current.version, notes: asks, estimated_usd: 0.013 };
      const drafted = await draftResponse(db, gateway, { rfp_id: req.rfp_id, requirement_id, correlation_id, revise: { notes } });
      if (drafted.status !== "ok" || !drafted.response_item) return { revised: false, status: drafted.status, reason: drafted.reason ?? "No revision." };
      const check = await checkAnswer(db, gateway, drafted.response_item.response_item_id, correlation_id);
      return {
        revised: true,
        from_version: current.version,
        response_item_id: drafted.response_item.response_item_id,
        version: drafted.response_item.version,
        text: drafted.response_item.response_text,
        notes: asks,
        citation_flags: check.citations.flags,
        governance_flags: check.governance.flags,
      };
    },
  }),
  define({
    name: "draft_all",
    title: "Draft every open question",
    description:
      "Starts drafting the questions on an RFP that have no draft yet, as a background job. It drafts only as many as fit in the agent's remaining daily budget (or `limit`, if lower). Returns at once with the job id; follow it with list_jobs. Stops when this MCP server stops.",
    kind: "work",
    input: { rfp_id: z.string(), limit: z.number().int().min(1).optional(), dry_run: dryRun },
    run: async ({ db, gateway, agent, correlation_id }, { rfp_id, limit, dry_run }) => {
      const refusal = draftingRefusal(db, rfp_id);
      if (refusal) return { error: refusal };
      if (isJobLive(latestDraftingJob(db, rfp_id))) return { error: "A drafting run is already going on this RFP. Follow it with list_jobs." };
      const count = requirementsNeedingDraft(db, rfp_id).length;
      if (count === 0) return { error: "Every question the library can answer has a draft." };
      // The estimate runs high on purpose (about twice the measured cost), so the budget holds.
      const per = (await estimatedDraftCostUsd(db, rfp_id)) ?? 0.1;
      const remaining = Math.max(0, agent.daily_cap_usd - agentSpendToday(db, agent.name));
      const fits = Math.floor(remaining / Math.max(per, 0.001));
      const planned = Math.min(count, limit ?? count, fits);
      const plan = { questions_open: count, will_draft: planned, estimated_usd: Number((per * planned).toFixed(2)), budget_left_usd: Number(remaining.toFixed(2)) };
      if (dry_run) return { would: "draft", ...plan };
      if (planned === 0) return { error: `The agent's daily budget has $${remaining.toFixed(2)} left, not enough for one draft. It resets at midnight UTC.` };
      // D-182: the run is charged to the agent, so its daily cap counts it.
      const job = startJob(db, { kind: DRAFTING_KIND, rfp_id, correlation_id, progress_message: `${planned} to draft`, payload: chargeFields(currentCharge()) });
      // The plan was sized from the spend so far; runs on other RFPs spend the same cap, so each draft checks it again.
      const stopBefore = () => (agentSpendToday(db, agent.name) + per > agent.daily_cap_usd ? "The agent's daily budget is used up. It resets at midnight UTC." : null);
      runDetached(db, job.job_id, () => draftAll(db, gateway, rfp_id, correlation_id, { job_id: job.job_id, limit: planned, stopBefore }));
      return { started: true, job_id: job.job_id, ...plan };
    },
  }),
  define({
    name: "stop_drafting",
    title: "Stop a drafting run",
    description: "Ends an RFP's drafting run after the draft in progress. What it drafted stays.",
    kind: "work",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) => ({ stopped: stopDrafting(db, rfp_id) }),
  }),
  define({
    name: "run_checks",
    title: "Run the checks on an answer",
    description:
      "Runs the number, certification, trust and promise checks on one answer version and stores the flags. A blocked claim sends the answer to Compliance.",
    kind: "work",
    input: { response_item_id: z.string(), dry_run: dryRun },
    run: async ({ db, gateway, correlation_id }, { response_item_id, dry_run }) => {
      const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
      if (!item) return { error: `No answer ${response_item_id}.` };
      if (dry_run) return { would: "check", response_item_id, version: item.version };
      const { governance: r, citations } = await checkAnswer(db, gateway, response_item_id, correlation_id);
      return { citation_flags: citations.flags, counts: r.counts, status: r.status, risk_score: r.risk_score, flags: r.flags, figures_matched_by_value_only: r.fallback };
    },
  }),
  define({
    name: "ask_library",
    title: "Ask the library",
    description: "Finds the library answers that best answer a question in plain words; Jev reads the matches and ranks them. Costs a fraction of a cent.",
    kind: "work",
    input: { question: z.string().min(3) },
    run: async ({ db, gateway, correlation_id }, { question }) => {
      const found = await askLibrary(db, gateway, question, correlation_id);
      // D-122: library titles are past buyer questions and snippets are TSI's text; both go out fenced.
      return { ...found, hits: found.hits.map((h) => ({ ...h, title: untrusted(h.title), snippet: untrusted(h.snippet, "record") })) };
    },
  }),
  define({
    name: "draft_sme_question",
    title: "Draft a question to an expert",
    description:
      "Writes a question for the subject expert who owns a domain, about one answer or one question with no draft. It stays a draft: a person approves it before anyone is asked, and nothing is sent.",
    kind: "work",
    input: {
      domain: z.string().describe("Subject area, for example pricing or information_security."),
      open_question: z.string().min(5).describe("What the expert needs to settle."),
      response_item_id: z.string().optional(),
      requirement_id: z.string().optional(),
      dry_run: dryRun,
    },
    run: async ({ db, gateway, correlation_id }, { domain, open_question, response_item_id, requirement_id, dry_run }) => {
      if (!response_item_id && !requirement_id) return { error: "Pass response_item_id or requirement_id." };
      if (dry_run) return { would: "draft_sme_question", domain };
      const r = await draftSmeQuestion(db, gateway, { domain, open_question, response_item_id, requirement_id, correlation_id });
      return r.ok ? { sme_question_id: r.question.sme_question_id, status: r.question.status, to: r.recipient.name, subject: r.question.subject, body: r.question.body } : { error: r.error };
    },
  }),
];

export const PROPOSE_OPS: Op[] = [
  define({
    name: "edit_answer",
    title: "Edit an answer",
    description:
      "Writes a new version of an answer; the old one stays. An approved answer goes back to review. Pass base_version so an edit made on stale text is refused.",
    kind: "propose",
    input: { response_item_id: z.string(), text: z.string().min(1), base_version: z.number().int().optional(), dry_run: dryRun },
    run: ({ db, gateway, agent, correlation_id }, { response_item_id, text, base_version, dry_run }) => {
      const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
      if (!item) return { error: `No answer ${response_item_id}.` };
      const latest = currentDraft(db, item.requirement_id);
      if (base_version !== undefined && latest && latest.version !== base_version) {
        return { error: `The answer is at version ${latest.version} now, not ${base_version}. Read it again with get_answer.` };
      }
      if (dry_run) return { would: "edit", from_version: item.version, status_after: isApprovedStatus(item.status) ? "back to review" : item.status };
      const r = editResponse(db, { response_item_id, response_text: text, actor_id: agent.actor_id, ...asAgent(correlation_id) });
      // An agent's words are checked like a person's, in the background.
      if (r.ok) checkInBackground(db, gateway, r.response_item.response_item_id);
      return r.ok ? { response_item_id: r.response_item.response_item_id, version: r.response_item.version, status: r.response_item.status } : { error: r.error };
    },
  }),
  define({
    name: "write_answer",
    title: "Write an answer by hand",
    description: "Writes an answer to a question that has no draft, as its first version. It waits for a person to approve it.",
    kind: "propose",
    input: { requirement_id: z.string(), text: z.string().min(1), dry_run: dryRun },
    run: ({ db, gateway, agent, correlation_id }, { requirement_id, text, dry_run }) => {
      const req = requirementRow(db, requirement_id);
      if (!req) return { error: `No question ${requirement_id}.` };
      const closed = closedRefusal(db, req.rfp_id, "written");
      if (closed) return { error: closed };
      if (dry_run) return { would: "write", requirement_id, existing_version: currentDraft(db, requirement_id)?.version ?? null };
      const r = writeResponse(db, { rfp_id: req.rfp_id, requirement_id, response_text: text, actor_id: agent.actor_id, ...asAgent(correlation_id) });
      if (r.ok) checkInBackground(db, gateway, r.response_item.response_item_id);
      return r.ok ? { response_item_id: r.response_item.response_item_id, version: r.response_item.version, status: r.response_item.status } : { error: r.error };
    },
  }),
  define({
    name: "record_sme_reply",
    title: "Record an expert's reply",
    description: "Records what a subject expert answered to an approved question, so the answer can be redrafted from it.",
    kind: "propose",
    input: { sme_question_id: z.string(), answer_text: z.string().min(1), dry_run: dryRun },
    run: ({ db, agent, correlation_id }, { sme_question_id, answer_text, dry_run }) => {
      const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
      if (!q) return { error: `No SME question ${sme_question_id}.` };
      const closed = closedRefusal(db, q.rfp_id, "recorded");
      if (closed) return { error: closed };
      if (q.status === "answered" || q.answer_text?.trim()) return { error: "This question already has the expert's reply. It isn't overwritten." };
      if (!TAKES_A_REPLY.has(q.status)) return { error: `This question is ${label(q.status).toLowerCase()}. Only a question a person approved and sent can take a reply.` };
      if (dry_run) return { would: "record_reply", status_before: q.status };
      const r = recordAnswer(db, { sme_question_id, answer_text, actor_id: agent.actor_id, ...asAgent(correlation_id) });
      return r.ok ? { sme_question_id, status: r.question.status } : { error: r.error };
    },
  }),
  define({
    name: "set_question_owner",
    title: "Set who owns questions",
    description: "Assigns questions on an RFP to a person in the roster, or clears the owner with owner_id null.",
    kind: "propose",
    input: { rfp_id: z.string(), requirement_ids: z.array(z.string()).min(1), owner_id: z.string().nullable(), dry_run: dryRun },
    run: ({ db, agent, correlation_id }, { rfp_id, requirement_ids, owner_id, dry_run }) => {
      if (dry_run) return { would: "assign", questions: requirement_ids.length, owner_id };
      return assignQuestionOwners(db, { rfp_id, scope: { kind: "questions", requirement_ids }, owner_id, actor_id: agent.actor_id, reason: `Set by the agent key ${agent.name} for ${actorName(agent.on_behalf_of)}`, ...asAgent(correlation_id) });
    },
  }),
  define({
    name: "confirm_field",
    title: "Confirm an RFP fact",
    description:
      "Settles a field extraction left missing, ambiguous or conflicting (see list_open_fields). A date the schedule hangs on must read as a date. The change is recorded against the agent.",
    kind: "propose",
    input: { extracted_field_id: z.string(), value: z.string().min(1), dry_run: dryRun },
    run: ({ db, agent, correlation_id }, { extracted_field_id, value, dry_run }) => {
      const f = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, extracted_field_id)).get();
      if (!f) return { error: `No field ${extracted_field_id}.` };
      const closed = closedRefusal(db, f.rfp_id, "confirmed");
      if (closed) return { error: closed };
      if (f.status === "human_confirmed") return { error: `${f.field_name} is already confirmed, by ${f.confirmed_by ?? "a person"}. Only a missing, ambiguous or conflicting field is settled here.` };
      if (dry_run) return { would: "confirm", field: f.field_name, from: untrusted(f.extracted_value), to: value };
      return confirmField(db, { extracted_field_id, human_value: value, confirmed_by: agent.actor_id, ...asAgent(correlation_id) });
    },
  }),
];

export const ASK_OPS: Op[] = [
  define({
    name: "ask_person",
    title: "Request a decision from a person",
    description:
      "Files a request in the person's Today for an act only a person may do: approve answers, record the pursue decision, set the tier, promote library entries, send a review link or authorize the submission. The person does it; you can't. For approve_answers pass the response_item_ids; the person can approve them all from the card.",
    kind: "ask",
    input: {
      // An `act` request is filed only with the card it names, by the act door (./acts.ts).
      kind: z.enum(AGENT_REQUEST_KIND).exclude(["act"]),
      summary: z.string().min(5).max(200).describe("One line the person reads first, e.g. 'Approve 33 clean answers on Denver Health'."),
      rationale: z.string().max(2000).optional().describe("Why you think the person should say yes: checks run, flags left, what you changed."),
      rfp_id: z.string().optional(),
      object_ids: z.array(z.string()).max(100).optional().describe("Answers (response_item_id) or library entries (content_item_id) the ask is about."),
    },
    run: ({ db, agent }, input) => {
      // The RFP named, and for approvals the RFPs the answers are on.
      const answers = input.kind === "approve_answers" && input.object_ids?.length ? db.select({ rfp_id: response_items.rfp_id }).from(response_items).where(inArray(response_items.response_item_id, input.object_ids)).all() : [];
      for (const rfp_id of new Set([...(input.rfp_id ? [input.rfp_id] : []), ...answers.map((a) => a.rfp_id)])) {
        const closed = closedRefusal(db, rfp_id, "asked");
        if (closed) return { error: closed };
      }
      const r = fileRequest(db, { ...input, agent_name: agent.name, on_behalf_of: agent.on_behalf_of });
      return r.ok ? { request_id: r.request.request_id, status: r.request.status, open_in_app: r.open_in_app } : { error: r.error };
    },
  }),
  define({
    name: "my_requests",
    title: "My requests",
    description: "This agent's requests to people and how each ended: open, done, declined or withdrawn, with who decided and when.",
    kind: "read",
    input: {},
    run: ({ db, agent }) =>
      requestsFor(db, agent.name).map((r) => ({
        request_id: r.request_id,
        kind: r.kind,
        summary: r.summary,
        status: r.status,
        decided_by: r.decided_by,
        decided_at: r.decided_at,
        note: untrusted(r.decision_note, "record"),
      })),
  }),
];
