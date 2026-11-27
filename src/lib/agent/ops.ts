import { and, desc, eq, gt, inArray, isNull, or, getTableColumns } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import { z } from "zod";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { ENTITY, LINE_OF_BUSINESS, type AGENT_LANE } from "@/lib/domain/enums";
import { accounts, agent_keys, content_items, jobs, response_items, workflow_events } from "@/lib/domain/schema";
import { stripPlanted } from "@/lib/ai-gateway/trust-boundary";
import { requirementsView } from "@/lib/extract/requirements-view";
import { withExpiry } from "@/lib/extract/jobs";
import { searchContent } from "@/lib/retrieve/search";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { countPastBids, toldBuyer } from "@/lib/library/past-bids";
import { previewFactWording, RULE_NAMES } from "@/lib/library/fact-wording";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { rfpFrame } from "@/lib/rfp/frame";
import { openActs } from "@/lib/today/acts";
import { teamViewer, viewerOf, type Viewer } from "@/lib/today/viewer";
import { TEAM_QUEUE } from "@/lib/shell/actor";
import { confirmFieldsDetail } from "@/lib/today/detail";
import { smeQuestionsFor } from "@/lib/review/sme";
import { playbookSpec } from "./playbooks";
import { hookFor, recentDeliveries, routinesFor } from "./routines";
import { agentSpendToday } from "./spend";
import { notPractice, practiceIds } from "@/lib/tour/practice-scope";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * The agent surface. One registry of operations that the MCP server (scripts/rfx-mcp.ts) and the
 * CLI (scripts/rfx.ts) both serve, so an agent and a person at a terminal see the same thing.
 *
 * Every op sits in one lane, and the lane decides what it may do:
 * - read: no model calls, no writes.
 * - work: spends AI money inside the agent's daily cap (./spend.ts) and the site's ceiling.
 * - propose: writes, but only reversible, versioned changes a person can undo or overrule.
 * - ask: files a request in Today for something only a person may do (./requests.ts).
 * No lane does the always-human list (AGENTS.md rule 12): no op approves, decides,
 * promotes, dispatches or submits, whoever calls it.
 *
 * Text that came from a buyer's document is untrusted (AGENTS.md rule 6). It goes out inside
 * `{ untrusted: true, text }` with planted lines removed, so the calling agent can tell data
 * from instructions. D-122: so does every other free text a person or a model wrote outside
 * the agent's control (RFP names and issuers, library entries, expert replies, reasons in the
 * log); only ids, states, dates, numbers and the app's own labels go out bare.
 */

function versionIds(db: Db, requirement_id: string): string[] {
  return db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().map((r) => r.id);
}

export type OpKind = (typeof AGENT_LANE)[number];

/** Who is calling. Agents act as themselves, on behalf of a named person. */
export interface AgentIdentity {
  /** "local", or a key's name. */
  name: string;
  /** The agent key's id on the hosted endpoint; the call rate limit counts by it (D-125). None locally. */
  key_id?: string;
  /** Written as the actor on everything the agent changes: "agent.local". */
  actor_id: string;
  /** The person the agent works for. */
  on_behalf_of: string;
  /** Lanes this caller may use. */
  lanes: ReadonlySet<OpKind>;
  /** USD the agent may spend on model calls per UTC day. */
  daily_cap_usd: number;
}

export interface OpContext {
  db: Db;
  gateway: AiGateway;
  agent: AgentIdentity;
  /** One per call: every event and AI run the call causes carries it, so Activity can trace it back. */
  correlation_id: string;
}

export interface Op<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  kind: OpKind;
  input: S;
  run: (ctx: OpContext, args: z.infer<z.ZodObject<S>>) => unknown;
  /** Served only while this holds, listed and called alike (D-192: show_table, while Ask's tables are on). */
  when?: () => boolean;
  /** The MCP Apps view a host draws the op's result with (D-192). */
  ui?: { resourceUri: string };
}

export const define = <S extends z.ZodRawShape>(op: Op<S>) => op as unknown as Op;

/**
 * Text the agent must read as data, fenced. `buyer` also removes a buyer's line claiming TSI
 * already meets a requirement; TSI's own text (library answers, expert replies, notes) says that
 * legitimately, so it passes "record". Ask labels the same text by source with `outside()`
 * (`lib/ask/untrusted.ts`, the list of untrusted sources).
 */
export function untrusted(text: string | null | undefined, from: "buyer" | "record" = "buyer") {
  if (!text) return null;
  const { text: clean, removed } = stripPlanted(text, { buyer: from === "buyer" });
  return removed.length ? { untrusted: true as const, text: clean, planted_lines_removed: removed.length } : { untrusted: true as const, text: clean };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export const READ_OPS: Op[] = [
  define({
    name: "whats_on_my_plate",
    title: "What's on my plate",
    description:
      "The open acts from Today for one person, most urgent first: what needs doing, on which RFP, when it is due, and what it waits on. Start here.",
    kind: "read",
    input: { person_id: z.string().optional().describe("Person id such as nikki.parker. Defaults to the RFP lead.") },
    run: ({ db, agent }, { person_id }) => {
      // D-132: a person's practice RFP is on their Today, never an agent's.
      const practice = practiceIds(db);
      return openActs(db, todayOf(db, person_id ?? agent.on_behalf_of))
        .filter((a) => !a.rfpId || !practice.has(a.rfpId))
        .map((a) => ({
        id: a.id,
        kind: a.kind,
        title: untrusted(a.title),
        rfp_id: a.rfpId,
        rfp: untrusted(a.rfpName),
        due: a.dueText,
        priority: a.priority,
        stage: a.stage,
        evidence: untrusted(a.evidenceSummary),
        waiting_on: a.waitingOn ?? null,
        running: a.running ?? null,
        open_in_app: a.href,
      }));
    },
  }),
  define({
    name: "list_rfps",
    title: "List RFPs",
    description: "Every RFP in the portfolio with its stage, deadline, owner, next action, blocker, open gates and AI spend.",
    kind: "read",
    input: {},
    run: ({ db }) =>
      portfolioRows(db).map((r) => ({
        rfp_id: r.rfp_id,
        name: untrusted(r.rfp_name),
        issuer: untrusted(r.issuer_name),
        solicitation_number: untrusted(r.solicitation_number),
        stage: r.lifecycle_state,
        tier: r.support_tier,
        deadline: r.submission_deadline,
        timezone: r.submission_timezone,
        owner: r.owner_name,
        lead: r.lead_name,
        next_action: untrusted(r.next_action, "record"),
        next_action_due_at: r.next_action_due_at,
        blocker: untrusted(r.blocker, "record"),
        open_gates: r.open_gate_count,
        awaiting_sme: r.awaiting_sme_count,
        schedule: r.schedule,
        running_job: r.job,
        spend_usd: r.spend_usd,
      })),
  }),
  define({
    name: "get_rfp",
    title: "Get one RFP",
    description: "One RFP's frame: stage facts, bid decision, tier, deadline and counts of questions, approved answers, open SME questions and missing fields.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) => {
      const f = rfpFrame(db, rfp_id);
      if (!f) return { error: `No RFP ${rfp_id}.` };
      return {
        rfp_id,
        name: untrusted(f.rfp.rfp_name),
        issuer: untrusted(f.rfp.issuer_name),
        solicitation_number: untrusted(f.rfp.solicitation_number),
        stage: f.rfp.lifecycle_state,
        package: f.rfp.package_completeness_state,
        // As a person confirmed it or extraction read it from the buyer's documents.
        deadline: untrusted(f.deadlineSource),
        decision: f.decision ? { decision: f.decision.decision, owner: f.decision.decision_owner_id, decided_at: f.decision.decided_at } : null,
        tier: f.tier?.assigned_tier ?? f.rfp.support_tier ?? null,
        facts: f.facts,
        counts: f.counts,
      };
    },
  }),
  define({
    name: "list_questions",
    title: "List an RFP's questions",
    description:
      "An RFP's requirements and questions with the latest answer's status and the library's coverage read. Filter to what has no draft or what is not yet approved.",
    kind: "read",
    input: {
      rfp_id: z.string(),
      only: z.enum(["all", "no_draft", "not_approved", "gates"]).optional().describe("Default all."),
      limit: z.number().int().min(1).max(500).optional(),
    },
    run: ({ db }, { rfp_id, only = "all", limit = 200 }) => {
      const view = requirementsView(db, rfp_id);
      const ids = view.rows.map((r) => r.id);
      const latest = new Map<string, { status: string; version: number; response_item_id: string }>();
      if (ids.length) {
        for (const r of db
          .select({ requirement_id: response_items.requirement_id, status: response_items.status, version: response_items.version, response_item_id: response_items.response_item_id })
          .from(response_items)
          .where(inArray(response_items.requirement_id, ids))
          .all()) {
          const seen = latest.get(r.requirement_id);
          if (!seen || r.version > seen.version) latest.set(r.requirement_id, r);
        }
      }
      const rows = view.rows
        .map((r) => ({ r, answer: latest.get(r.id) ?? null }))
        .filter(({ r, answer }) => {
          if (only === "gates") return !!r.gate;
          if (only === "no_draft") return r.kind === "question" && !answer;
          if (only === "not_approved") return r.kind === "question" && !isApprovedStatus(answer?.status);
          return true;
        })
        .slice(0, limit)
        .map(({ r, answer }) => ({
          requirement_id: r.id,
          label: r.label,
          kind: r.kind,
          mandatory: r.mandatory,
          category: r.category,
          text: untrusted(r.text),
          answer: answer ? { status: answer.status, version: answer.version } : null,
          gate: r.gate ? { category: r.gate.category, classification: r.gate.classification, disposition: r.gate.disposition } : null,
          library: r.library ? { level: r.library.level, best: r.library.best?.title ?? null } : null,
        }));
      return { facts: view.facts, coverage: view.coverage, rows };
    },
  }),
  define({
    name: "get_answer",
    title: "Get an answer",
    description:
      "The latest drafted answer to one question (by requirement_id, or by the response_item_id a wake-up names): text, status, version, cited claims, confidence, every governance flag the checks raised, and the last reviewer's send-back note.",
    kind: "read",
    input: { requirement_id: z.string().optional(), response_item_id: z.string().optional() },
    run: ({ db }, { requirement_id, response_item_id }) => {
      const req =
        requirement_id ??
        (response_item_id ? db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get()?.id : undefined);
      if (!req) return { error: "Name the question (requirement_id) or the answer (response_item_id)." };
      const r = db.select().from(response_items).where(eq(response_items.requirement_id, req)).orderBy(desc(response_items.version)).get();
      if (!r) return { error: "No answer drafted for this question yet." };
      const sentBack = db
        .select({ by: workflow_events.actor_id, at: workflow_events.event_at, note: workflow_events.reason })
        .from(workflow_events)
        .where(and(eq(workflow_events.event_type, "response_item.sent_back"), eq(workflow_events.related_object_type, "response_item"), inArray(workflow_events.related_object_id, versionIds(db, req))))
        .orderBy(desc(workflow_events.sequence))
        .get();
      return {
        requirement_id: req,
        response_item_id: r.response_item_id,
        version: r.version,
        status: r.status,
        text: r.response_text,
        claims: r.claims,
        sources: r.source_content_item_ids,
        confidence: r.confidence_profile,
        flags: r.governance_flags,
        required_domain_reviews: r.required_domain_reviews,
        last_sent_back: sentBack ?? null,
      };
    },
  }),
  define({
    name: "search_library",
    title: "Search the library",
    description:
      "Search approved and imported answers the way drafting does: by default only what drafting may cite (no rejected, retired, folded or empty entries). Pass usable_only false to include retired entries, which must never be cited.",
    kind: "read",
    input: {
      query: z.string().min(2),
      usable_only: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    },
    run: ({ db }, { query, usable_only = true, limit = 10 }) =>
      searchContent(db, { query, usableOnly: usable_only, limit, mode: "library" }).map((h) => ({
        content_item_id: h.content_item_id,
        // A library title is usually the question a buyer once asked; the snippet is TSI's answer.
        title: untrusted(h.title),
        trust_status: h.trust_status,
        usage_count: h.usage_count,
        lines_of_business: h.line_of_business_tags,
        subjects: h.domain_tags,
        snippet: untrusted(h.snippet, "record"),
        partial_match: h.near ?? false,
      })),
  }),
  define({
    name: "get_library_entry",
    title: "Get a library entry",
    description: "One library entry in full: question, answer, trust status, owner, tags and when it was last used and reviewed.",
    kind: "read",
    input: { content_item_id: z.string() },
    run: ({ db }, { content_item_id }) => {
      const c = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
      if (!c) return { error: `No library entry ${content_item_id}.` };
      // D-145: a retired or folded entry is named, never handed over to quote.
      const folded = (c.metadata as { refine?: { duplicate_of?: string } }).refine?.duplicate_of ?? null;
      if ((RETIRED_TRUST as readonly string[]).includes(c.trust_status) || folded)
        return { content_item_id, title: untrusted(c.title), trust_status: c.trust_status, ...(folded ? { folded_into: folded } : {}), note: "Retired from the library. Don't cite it." };
      return {
        content_item_id,
        title: untrusted(c.title),
        type: c.content_type,
        answer: untrusted(c.content_text_or_reference, "record"),
        trust_status: c.trust_status,
        owner_id: c.owner_id,
        lines_of_business: c.line_of_business_tags,
        subjects: c.domain_tags,
        usage_count: c.usage_count,
        last_used_at: c.last_used_at,
        origin: c.origin,
      };
    },
  }),
  define({
    name: "fact_wording",
    title: "Library answers the Facts list would reword",
    description:
      "D-379. The library answers whose wording contradicts a confirmed fact, grouped by fact, with each sentence before and after the fixed rule that rewrites it, and the sentences no rule can fix (for an expert). Read only: a person applies the changes on Library › Facts.",
    kind: "read",
    input: {},
    run: ({ db }) =>
      previewFactWording(db).groups.map((g) => ({
        fact_id: g.fact_id,
        fact: g.label,
        value: g.value,
        kept_by: g.owner,
        answers: g.items.map((i) => ({
          content_item_id: i.id,
          title: untrusted(i.title),
          trust_status: i.trust_status,
          version: i.version,
          sent_before: i.sent_before,
          changes: i.changes.map((c) => ({ rule: RULE_NAMES[c.rule], before: untrusted(c.before, "record"), after: untrusted(c.after, "record") })),
        })),
        for_an_expert: g.left.map((l) => ({ content_item_id: l.id, title: untrusted(l.title), sentence: untrusted(l.sentence, "record") })),
      })),
  }),
  define({
    name: "count_past_bids",
    title: "Count past bids",
    description:
      "Counting and portfolio questions over every proposal TSI shipped (D-154): which bids asked about a subject, for a buyer, entity, line of business or date range. Reads every shipped piece, not a search's top hits, so the count is complete. Words must all appear in the buyer's question or TSI's answer. Outcomes come from the CRM when the bid is matched to its record.",
    kind: "read",
    input: {
      words: z.string().optional(),
      buyer: z.string().optional(),
      entity: z.enum(ENTITY).optional(),
      line_of_business: z.enum(LINE_OF_BUSINESS).optional(),
      since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    run: ({ db }, { limit = 50, ...filters }) => {
      // D-132: a practice RFP's shipped pieces are never an agent's.
      const r = countPastBids(db, { ...filters, noPractice: true }, limit);
      return {
        bids: r.bids,
        matching_pieces: r.pieces,
        by_outcome: r.by_outcome,
        list: r.list.map((b) => ({ ...b, buyer: untrusted(b.buyer), questions: b.questions.map((q) => untrusted(clip(q, 300))) })),
        note: "Bid dates are the files' save dates unless the bid is matched to its CRM record.",
      };
    },
  }),
  define({
    name: "what_we_told_buyer",
    title: "What we told a buyer",
    description: "Everything TSI sent one buyer in shipped proposals, newest first, optionally narrowed to pieces containing all the given words (D-154). Each piece is the buyer's question and TSI's answer.",
    kind: "read",
    input: { buyer: z.string().min(2), words: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
    run: ({ db }, { buyer, words, limit = 50 }) => {
      // D-132: a practice RFP's shipped pieces are never an agent's, as in every other agent read.
      const r = toldBuyer(db, buyer, words, limit, { noPractice: true });
      return {
        pieces: r.pieces,
        bids: r.bids,
        list: r.list.map((p) => ({ bid_key: p.bid_key, shipped_on: p.shipped_on, outcome: p.outcome, question: untrusted(p.question), answer: untrusted(clip(p.answer_text, 2000), "record") })),
      };
    },
  }),
  define({
    name: "activity_since",
    title: "Activity since",
    description:
      "The workflow events after a sequence number, oldest first: who did what, when, and why. Pass the last sequence you saw to follow along without missing anything.",
    kind: "read",
    input: {
      after_sequence: z.number().int().min(0).optional().describe("Default 0, the start."),
      rfp_id: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    run: ({ db }, { after_sequence = 0, rfp_id, limit = 100 }) => {
      const rows = db
        .select({ ...getTableColumns(workflow_events), actor_type: typeByRule() })
        .from(workflow_events)
        // D-132: events on a practice RFP stay out (an rfp_id naming one is refused in runOp).
        .where(
          rfp_id
            ? and(gt(workflow_events.sequence, after_sequence), eq(workflow_events.rfp_id, rfp_id))
            : and(gt(workflow_events.sequence, after_sequence), or(isNull(workflow_events.rfp_id), notPractice(workflow_events.rfp_id))),
        )
        .orderBy(workflow_events.sequence)
        .limit(limit)
        .all();
      return {
        events: rows.map((e) => ({
          sequence: e.sequence,
          at: e.event_at,
          type: e.event_type,
          rfp_id: e.rfp_id,
          actor: e.actor_id,
          actor_type: e.actor_type,
          from: e.previous_state,
          to: e.new_state,
          reason: e.reason ? untrusted(clip(e.reason, 400), "record") : null,
          object: e.related_object_type ? { type: e.related_object_type, id: e.related_object_id } : null,
        })),
        next_after_sequence: rows.at(-1)?.sequence ?? after_sequence,
      };
    },
  }),
  define({
    name: "list_jobs",
    title: "List background jobs",
    description: "Extraction, decision, drafting and check runs: which are running, how far along, and how each ended.",
    kind: "read",
    input: { rfp_id: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
    run: ({ db }, { rfp_id, limit = 20 }) =>
      db
        .select()
        .from(jobs)
        .where(rfp_id ? eq(jobs.rfp_id, rfp_id) : or(isNull(jobs.rfp_id), notPractice(jobs.rfp_id)))
        .orderBy(desc(jobs.created_at))
        .limit(limit)
        .all()
        .map((j) => withExpiry(j)!)
        .map((j) => ({
          job_id: j.job_id,
          kind: j.kind,
          rfp_id: j.rfp_id,
          status: j.status,
          progress: j.progress,
          message: j.progress_message,
          error: j.error,
          created_at: j.created_at,
          finished_at: j.finished_at,
        })),
  }),
  define({
    name: "list_sme_questions",
    title: "List SME questions",
    description: "An RFP's questions to subject experts: who each is for, its status, when it is due, and the reply once recorded.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) =>
      smeQuestionsFor(db, rfp_id).map((q) => ({
        sme_question_id: q.sme_question_id,
        requirement_id: q.requirement_id,
        domain: q.domain,
        expert: q.sme_person_id,
        subject: untrusted(q.subject, "record"),
        body: untrusted(q.body, "record"),
        status: q.status,
        due_at: q.due_at,
        answer: untrusted(q.answer_text, "record"),
      })),
  }),
  define({
    name: "list_open_fields",
    title: "List fields to confirm",
    description: "The RFP facts extraction could not settle (missing, ambiguous or conflicting), with what it read. A person confirms one on the RFP's Fields page; ask yours with ask_person.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) => {
      const d = confirmFieldsDetail(db, rfp_id);
      return d.open.map((f) => ({ extracted_field_id: f.id, field: f.name, label: f.label, status: f.status, critical: f.critical, extracted: untrusted(f.extracted) }));
    },
  }),
  define({
    name: "spend_status",
    title: "Spend status",
    description: "What this agent has spent on model calls today against its daily cap.",
    kind: "read",
    input: {},
    run: ({ db, agent }) => ({ agent: agent.name, spent_today_usd: agentSpendToday(db, agent.name), daily_cap_usd: agent.daily_cap_usd }),
  }),
  define({
    name: "my_routines",
    title: "My routines",
    description:
      "The routines a person turned on for this agent (D-103): each playbook, what wakes it, and when it last did; whether the wake address is working; and the last few wake-ups. A person sets these in Settings › Agents.",
    kind: "read",
    input: {},
    run: ({ db, agent }) => {
      const key = db.select().from(agent_keys).where(eq(agent_keys.name, agent.name)).get();
      if (!key) return { routines: [], note: "Routines belong to hosted keys. This agent runs on this computer, so nothing wakes it but you." };
      const hook = hookFor(db, key.key_id);
      return {
        wake_address: hook ? { format: hook.format, host: new URL(hook.url).host, working: !hook.disabled_at, last_status: hook.last_status, off_because: hook.disabled_reason } : null,
        routines: routinesFor(db, key.key_id).map((r) => {
          const spec = playbookSpec(r.playbook);
          return { playbook: r.playbook, title: spec.title, when: r.wake_on === "schedule" ? `${r.at_time} on days ${r.days?.join(",")} (TSI time)` : spec.when, next_at: r.next_fire_at, last_woke_at: r.last_fired_at };
        }),
        recent: recentDeliveries(db, key.key_id, 5).map((d) => ({ at: d.created_at, playbook: d.playbook, status: d.status, result: d.last_status })),
      };
    },
  }),
];


/**
 * Whose Today an agent reads: with an account, as that person sees it (role and all, like `myViewer`). With no account,
 * the team queue for the RFP lead (the default `on_behalf_of`, as before), and any other id reads only its own acts.
 */
function todayOf(db: Db, actor_id: string): Viewer {
  const a = db.select({ person_id: accounts.person_id, role: accounts.role }).from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (a) return viewerOf({ person_id: a.person_id, actor_id, role: a.role });
  return actor_id === TEAM_QUEUE ? teamViewer() : viewerOf({ actor_id });
}
