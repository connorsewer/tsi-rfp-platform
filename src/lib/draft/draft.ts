import { bracketMarkers } from "@/lib/draft/sentences";
import { carriedFields } from "@/lib/write/field-values";
import { checkboxOptions, chosenIn } from "@/lib/write/checkbox-options";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { keepFigures, withoutFigures } from "@/lib/exhibits/figures";
import { currentResponse, nextVersionNumber, writeVersion } from "@/lib/domain/latest-version";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { bidContext, hasBidContext } from "./bid-context";
import { summaryBasis, summaryKind, summarySnapshot, summaryTooSoon } from "./summary";
import { propose, type ChangeSource } from "@/lib/changes/proposed";
import { noteRecord, revisionInput, type RevisionNote } from "./revise";
import { addedEntries, withAddedEntries } from "./added-entries";
import { writerWord, writerWordHit } from "@/lib/retrieve/writer-words";
import type { ConfidenceProfile } from "@/lib/ai-gateway/task-schemas";
import { RFP_LIFECYCLE_STATE, type RfxType } from "@/lib/domain/enums";
import { LOB_WORDS } from "@/lib/library/labels";
import {
  ai_runs,
  pre_decision_work_authorizations,
  requirements,
  response_items,
  retrieval_snapshots,
  rfp_opportunities,
  source_references,
  workflow_events,
} from "@/lib/domain/schema";
import type { CitedClaim } from "@/lib/domain/source-reference";
import { retrieveForRequirement } from "@/lib/retrieve/retrieve";
import { writeNoteVersion } from "@/lib/export/matrix-notes";
import { BRANDED, COMPANY } from "@/lib/rfp/entity";
import { libraryScope } from "./library-scope";
import { ownAnswerIds } from "@/lib/retrieve/own-answers";
import { expertReplyId } from "@/lib/retrieve/expert-replies";
import { sourceObjectFor } from "@/lib/retrieve/outside-sources";
import { policy } from "@/config/policy";
import { sourceNotes } from "./source-notes";
import { frozenSourcesFor, sourceStanding } from "./sources";
import { metaTalkIn } from "./voice";
import { boldTitlesToHeadings, hasBoldTitles, withoutShortHeadings } from "./part-headings";
import { destinations } from "@/lib/extract/destinations";
import { routingFor } from "./confidence";
import { blanksIn, fillClientField } from "@/lib/retrieve/import/tidy";
import { recordEvent } from "@/lib/domain/events";
import { turnPerson } from "@/lib/domain/charge";
import { sha256Hex } from "@/lib/text/hash";
import { rfpIs } from "@/lib/rfp/state-words";
import { listHold } from "@/lib/extract/list-gate";
import { speedFor } from "./speed";
import { draftingRuleLines } from "./drafting-rule";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import { clipAtWord } from "@/lib/text/clip";
import { fitTable, holdsTable, tableToFill } from "./fill-table";
import { asksForTable, tablesElsewhere } from "./rfp-tables";
import { COVERED_SEARCH_MOST, coveredRows, coveredWords } from "@/lib/response/covers";

/**
 * WO-draft item 2. Two phases, in order (plan §5b rule 2):
 *   1. retrieve  -> a frozen `retrieval_snapshots` row.
 *   2. AI-TASK-009 reads that set and nothing else. No tools, no second search.
 *
 * A claim that cites an id outside the frozen set is not trusted and not
 * deleted: the id is dropped, the claim is marked `unsupported`, and its text is
 * added to `unsupported_inferences` where a reviewer will see it.
 */

export type ResponseItemRow = typeof response_items.$inferSelect;

export interface DraftInput {
  rfp_id: string;
  requirement_id: string;
  correlation_id: string;
  /**
   * D-115: write the next version of the latest one, changing what these notes ask. D-178: with
   * `propose`, the new words wait in proposed_changes for a person instead of becoming a version.
   */
  revise?: {
    notes: RevisionNote[];
    /** D-589: library entries a person pointed to, drawn on beside the answer's own sources. */
    entries?: readonly string[];
    /** D-591: a writer's words for this question (`writer_word_` ids), drawn on as a source outside the library. */
    words?: readonly string[];
    /** `vet` reads the new words before they are proposed; a reason it returns proposes nothing and comes back as the skip's reason. */
    propose?: { batch_id: string; actor_id: string; reason: string; source?: ChangeSource; vet?: (words: string) => string | null };
  };
  /**
   * D-298: draft a compliance matrix row's notes instead of an answer. The same read and call; the
   * words land in `matrix_notes`, never in `response_items`, and a decline isn't kept.
   */
  note?: true;
}

export interface DraftResult {
  /** `cannot_complete_safely`: nothing relevant in the library. The answer needs an expert, not a model. */
  status: "ok" | "skipped" | "cannot_complete_safely";
  reason?: string;
  /** D-178: the words went to proposed_changes; no version was written. */
  proposed?: true;
  response_item: ResponseItemRow | null;
  retrieval_snapshot_id: string | null;
  ai_run_id: string | null;
  /** Ids dropped because they were not in the frozen set. */
  rejected_source_ids: string[];
  stale_source_ids: string[];
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export { lobFilter } from "./library-scope";

export const NO_RELEVANT_SOURCE = "No relevant approved-or-candidate source in the library for this question. It needs an expert.";

const DRAFTABLE_FROM = RFP_LIFECYCLE_STATE.indexOf("pursue_approved");
/** The task type a pre-decision authorization has to permit before anything is drafted. */
export const PRE_DECISION_DRAFTING_TASK = "response_drafting";

/**
 * A closed RFP takes no more work. Null when the RFP is open (or unknown: the caller says so).
 * `done` finishes the sentence: "drafted", "written", "recorded"...
 */
export function closedRefusal(db: Db, rfp_id: string, done = "drafted"): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || !rfp.state.endsWith("_closed")) return null;
  return `This RFP is ${rfpIs(rfp.state)}, so nothing more is ${done} for it.`;
}

/**
 * D-506b. Whether the RFP is at or past the pursue decision, with no authorization counted. First drafts start on their
 * own only then: a pre-decision authorization lets a person draft, and does not start a run.
 */
export function pastPursueDecision(db: Db, rfp_id: string): boolean {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return !!rfp && RFP_LIFECYCLE_STATE.indexOf(rfp.state) >= DRAFTABLE_FROM;
}

/**
 * D-519 (Signet Lite stop A1): whether drafting waits for the pursue decision at all. On by Connor's approval; env
 * DRAFT_BEFORE_PURSUE=off turns it back to the vault rule (BR-006), as each Lite switch can be.
 */
export function draftsBeforePursue(): boolean {
  return process.env.DRAFT_BEFORE_PURSUE?.trim() !== "off" && policy.drafting.before_pursue.value;
}

/**
 * D-519. The one rule for "may this RFP draft now, with no press": people's drafting acts read it through
 * `draftingRefusal`, and first drafts read it before they start, so the two can never disagree. With the switch on,
 * any open RFP may; with it off, only one at or past the pursue decision (a pre-decision authorization lets a person
 * draft, but never starts first drafts, D-506b).
 */
export function firstDraftsMayStart(db: Db, rfp_id: string): boolean {
  return closedRefusal(db, rfp_id) === null && (draftsBeforePursue() || pastPursueDecision(db, rfp_id));
}

/**
 * Drafting spends reasoning-tier money. With D-519's switch on it never waits for the pursue decision; with it off it
 * waits unless a person authorized drafting before it (vault BR-006). Null means go.
 */
export function draftingRefusal(db: Db, rfp_id: string, now = new Date()): string | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  const state = rfpIs(rfp.lifecycle_state);
  const closed = closedRefusal(db, rfp_id);
  if (closed) return closed;
  if (draftsBeforePursue() || pastPursueDecision(db, rfp_id)) return null;
  const authorized = db
    .select()
    .from(pre_decision_work_authorizations)
    .where(
      and(
        eq(pre_decision_work_authorizations.rfp_id, rfp_id),
        eq(pre_decision_work_authorizations.status, "active"),
        gt(pre_decision_work_authorizations.expiration_at, now.toISOString()),
      ),
    )
    .all()
    .some((a) => a.permitted_task_types.includes(PRE_DECISION_DRAFTING_TASK));
  if (authorized) return null;
  return `Drafting starts after the pursue decision. This RFP is ${state}. Before the decision it needs a pre-decision authorization that permits response drafting.`;
}

/** D-247. The buyer's document in its own words. An RFP is the drafter's default, and "other" has no name to give. */
const SOLICITATION: Partial<Record<RfxType, string>> = {
  rfi: "Request for Information (RFI)",
  rfq: "Request for Quotation (RFQ)",
  ifb: "Invitation for Bid (IFB)",
  itb: "Invitation to Bid (ITB)",
  itn: "Invitation to Negotiate (ITN)",
  csp: "Competitive Sealed Proposal (CSP)",
  sources_sought: "Sources Sought notice",
};

/** D-247. Whether TSI serves this buyer today, from the RFP's account type. Unknown or mixed says nothing. */
function relationshipOf(account_type: string | null | undefined): "existing_client" | "new_client" | undefined {
  if (account_type === "existing_client" || account_type === "renewal" || account_type === "expansion") return "existing_client";
  if (account_type === "new_logo") return "new_client";
  return undefined;
}

export interface DraftClient {
  name: string;
  short_name?: string;
  solicitation?: string;
  relationship?: "existing_client" | "new_client";
  segment?: string;
}

/**
 * D-219. The buyer as the drafter names it: the issuer, and the short name once a person set one.
 * D-247: and what the drafter should know about the bid: the solicitation's own name, whether TSI
 * already serves the buyer, and the line of business it is for.
 */
export function clientOf(
  rfp: Pick<typeof rfp_opportunities.$inferSelect, "issuer_name" | "client_short_name"> & Partial<Pick<typeof rfp_opportunities.$inferSelect, "rfx_type" | "account_type" | "line_of_business">>,
): DraftClient {
  const short = rfp.client_short_name?.trim();
  const solicitation = rfp.rfx_type ? SOLICITATION[rfp.rfx_type] : undefined;
  const relationship = relationshipOf(rfp.account_type);
  const segment = rfp.line_of_business && rfp.line_of_business !== "OTHER" ? LOB_WORDS[rfp.line_of_business] : undefined;
  return {
    name: rfp.issuer_name.trim(),
    ...(short ? { short_name: short } : {}),
    ...(solicitation ? { solicitation } : {}),
    ...(relationship ? { relationship } : {}),
    ...(segment ? { segment } : {}),
  };
}

/** Words on one page of a proposal template's body text (TSI Body Text, 11 pt, single-spaced, with the page's headings). */
export const WORDS_PER_PAGE = 450;

/** What the model is told about length and answer shape, in one line. */
export function formatConstraints(r: typeof requirements.$inferSelect): string | null {
  const parts = [`Response type: ${r.response_type.replace(/_/g, " ")}.`];
  if (r.response_type === "yes_no") parts.push("Begin with Yes or No, then give the one line of support, cited, in the answer text itself. A bare Yes or No is not an answer.");
  // D-333: a person marks the boxes; the drafter supports the mark and never makes one.
  if (r.response_type === "checkbox") {
    const marked = chosenIn(r.requirement_text, r.options_chosen);
    const options = checkboxOptions(r.requirement_text);
    if (marked.length) parts.push(`TSI marks the box for ${marked.join(" and ")}; the question prints with it marked. Begin with that choice in words, then give one line of support, cited.`);
    else if (options.length) parts.push(`The question's boxes are ${options.join(", ")}. A writer marks the box: never name the option TSI chooses. Write only the support, cited.`);
  }
  if (r.character_limit) parts.push(`Hard limit ${r.character_limit} characters.`);
  // D-241: a model can't see a page; a page of the template's body text holds about 450 words.
  if (r.page_limit) parts.push(`Hard limit ${r.page_limit} ${r.page_limit === 1 ? "page" : "pages"}, about ${Math.round(r.page_limit * WORDS_PER_PAGE).toLocaleString("en-US")} words.`);
  if (r.answer_slot) parts.push(`The answer is pasted into sheet ${r.answer_slot.sheet}, cell ${r.answer_slot.cell}.`);
  return parts.join(" ");
}

/**
 * D-424: whether the drafter starts each part of a long answer with a heading. Only a written answer
 * that prints as a section of the proposal in Word: never a matrix note, an executive summary or
 * cover letter, a yes/no or other set form, an answer under a character limit, or one that is
 * pasted into a spreadsheet cell or a portal field, where a heading would print as a bare line.
 */
export function partHeadings(
  r: { response_type: string; character_limit: number | null; answer_slot: unknown },
  o: { note: boolean; summary: boolean; destination: string | undefined },
): boolean {
  return r.response_type === "narrative" && !r.character_limit && !r.answer_slot && !o.note && !o.summary && (o.destination === undefined || o.destination === "word");
}

/**
 * A yes/no answer carries its one line of support in the words, not only in the claims: the
 * reviewer and the export read the words. When the drafter wrote a bare "Yes.", the first
 * supported claim follows it, with its citation.
 */
export function withYesNoSupport(text: string, claims: CitedClaim[], response_type: string): string {
  if (response_type !== "yes_no" || !/^\s*(yes|no)\s*[.!]?\s*$/i.test(text)) return text;
  const support = claims.find((c) => c.source_ids.length > 0 && c.support_class !== "unsupported");
  if (!support) return text;
  return `${text.trim().replace(/[.!]$/, "")}. ${support.claim_text.trim()} [${support.source_ids.join("; ")}]`;
}

/** Drops out-of-set ids and marks what it dropped. Pure, so the test can read it directly. */
export function enforceFrozenCitations(
  claims: CitedClaim[],
  frozenIds: string[],
): { claims: CitedClaim[]; rejected: string[]; unsupported: string[] } {
  const allowed = new Set(frozenIds);
  const rejected: string[] = [];
  const unsupported: string[] = [];
  const kept = claims.map((claim) => {
    const outside = claim.source_ids.filter((id) => !allowed.has(id));
    if (outside.length === 0) return claim;
    rejected.push(...outside);
    unsupported.push(claim.claim_text);
    return { ...claim, source_ids: claim.source_ids.filter((id) => allowed.has(id)), support_class: "unsupported" as const };
  });
  return { claims: kept, rejected, unsupported };
}

/**
 * A question the drafter declined, kept as an event: the batch run leaves it out of
 * its queue until a person drafts it by hand or writes it, and Write can say why.
 */
function recordDecline(db: Db, input: DraftInput, d: { reason_code: string; reason: string; retrieval_snapshot_id: string; ai_run_id: string | null }): void {
  const by = turnPerson();
  recordEvent(db, {
    correlation_id: input.correlation_id,
    rfp_id: input.rfp_id,
    event_type: "response_item.draft_declined",
    actor_type: by ? "user" : "system",
    actor_id: by ?? "draft.draftResponse",
    reason: d.reason,
    related_object_type: "requirement",
    related_object_id: input.requirement_id,
    metadata: { reason_code: d.reason_code, retrieval_snapshot_id: d.retrieval_snapshot_id, ai_run_id: d.ai_run_id },
  });
}

export interface DraftDecline {
  requirement_id: string;
  reason: string;
  reason_code: string;
  at: string;
}

/** The latest decline per question that still has no answer, for the RFP. */
export function draftDeclines(db: Db, rfp_id: string): Map<string, DraftDecline> {
  const answered = new Set(db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().map((r) => r.id));
  const rows = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.draft_declined")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const out = new Map<string, DraftDecline>();
  for (const r of rows) {
    const id = r.related_object_id;
    if (!id || answered.has(id) || out.has(id)) continue;
    out.set(id, { requirement_id: id, reason: r.reason ?? NO_RELEVANT_SOURCE, reason_code: String((r.metadata as { reason_code?: string } | null)?.reason_code ?? ""), at: r.event_at });
  }
  return out;
}

export async function draftResponse(db: Db, gateway: AiGateway, input: DraftInput): Promise<DraftResult> {
  const empty = { response_item: null, retrieval_snapshot_id: null, ai_run_id: null, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0, input_tokens: 0, output_tokens: 0 };
  const requirement = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!requirement) return { status: "skipped", reason: "No such requirement.", ...empty };
  const refusal = draftingRefusal(db, input.rfp_id) ?? (input.revise || currentResponse(db, input.requirement_id) ? null : listHold(db, input.rfp_id, input.requirement_id));
  if (refusal) return { status: "skipped", reason: refusal, ...empty };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;
  const scope = libraryScope(rfp);

  // D-115: a revision keeps the sources its answer was drafted from, so its citations still resolve.
  const revising = input.revise ? currentResponse(db, input.requirement_id) : undefined;
  if (input.revise && !revising) return { status: "skipped", reason: "There is no answer to revise yet.", ...empty };
  const kept = revising?.retrieval_snapshot_id ? db.select().from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, revising.retrieval_snapshot_id)).get() : undefined;

  // D-127: an executive summary or cover letter is drafted from the rest of the bid, once there is one.
  const basis = summaryBasis(db, input.rfp_id, requirement);
  const kind = summaryKind(requirement);
  if (kind && !basis && !kept) return { status: "skipped", reason: summaryTooSoon(kind), ...empty };
  // D-567: the RFP rows this answer covers are part of what it answers, for retrieval and for the drafter.
  const covered = coveredWords(coveredRows(db, input.rfp_id, requirement));
  // D-651: a table the buyer wants filled in is the answer's shape, unless the answer goes in one cell or is a matrix note.
  const table = input.note || requirement.answer_slot ? null : tableToFill(requirement.requirement_text);
  const asks = table ? asksForTable(db, requirement, table) : [];
  const elsewhere = table ? [] : tablesElsewhere(db, requirement);
  const also = [...asks, ...covered.texts].map((t) => t.text);
  const base =
    kept ??
    (basis ? summarySnapshot(db, input.rfp_id, requirement, basis) : null) ??
    (
      await retrieveForRequirement(db, gateway, {
        rfp_id: input.rfp_id,
        requirement_id: input.requirement_id,
        requirement_text: also.length ? clipAtWord([requirement.requirement_text, ...also].join("\n"), COVERED_SEARCH_MOST) : requirement.requirement_text,
        lob: scope.lob,
        excludeLob: scope.excludeLob,
        sharedIfNeutral: scope.sharedIfNeutral,
        correlation_id: input.correlation_id,
      })
    ).snapshot;
  // D-589: a rewrite also draws on the library entries a person pointed to, frozen with the answer's own sources.
  const added = input.revise?.entries?.length ? addedEntries(db, input.rfp_id, input.revise.entries) : null;
  if (added && !added.ok) return { status: "skipped", reason: added.why, ...empty };
  // D-591: and on a writer's words for this question, first of all, so the drafter's cap never drops them.
  const words = (input.revise?.words ?? []).flatMap((id) => {
    const w = writerWord(db, id);
    return w && !w.row.taken_back_at && w.row.requirement_id === input.requirement_id ? [writerWordHit(w)] : [];
  });
  const stillCited = new Set(revising?.source_content_item_ids ?? []);
  const snapshot = revising || added || words.length ? withAddedEntries(db, base, added?.items ?? [], words, (id) => stillCited.has(id)) : base;
  const frozen = frozenSourcesFor(db, snapshot.retrieval_snapshot_id);
  const stale_source_ids = frozen.stale.map((s) => s.content_item_id);
  // D-595: a question the library has nothing for is still drafted: how TSI will meet it, with a blank for each hard fact.
  // The frozen set and nothing else.
  const parent = requirement.parent_requirement_id
    ? db.select().from(requirements).where(eq(requirements.requirement_id, requirement.parent_requirement_id)).get()
    : undefined;
  // D-114: the kick-off, win themes, buyer answers and expert replies on file for this bid.
  const bid = bidContext(db, input.rfp_id, requirement.requirement_id);
  // Gaps item 1: a reply frozen as a source is read (and cited) there, not twice.
  const context = { ...bid, expert_replies: bid.expert_replies.filter((r) => !frozen.ids.includes(expertReplyId(r.source_object_id))) };
  // D-424: an answer that prints as a section of the proposal starts each part with a TSI heading.
  const headings = partHeadings(requirement, { note: !!input.note, summary: !!kind, destination: destinations(db, input.rfp_id).get(requirement.requirement_id)?.value });
  const run = await gateway.generate(
    contentRetrievalAndResponseDraftTask,
    {
      requirement_id: requirement.requirement_id,
      requirement_text: requirement.requirement_text,
      parent_context: parent?.requirement_text ?? null,
      ...(covered.read ? { covered_requirements: covered.texts } : {}),
      ...(table ? { table_to_fill: { grows: table.grows, asked_in: asks } } : {}),
      ...(elsewhere.length ? { tables_elsewhere: elsewhere.map((text) => ({ source_object_type: "table_elsewhere", source_object_id: requirement.requirement_id, text })) } : {}),
      retrieved_sources: frozen.sources,
      format_constraints: formatConstraints(requirement),
      source_standing: sourceStanding(frozen.used, ownAnswerIds(db, requirement.requirement_id), sourceNotes(db, frozen.ids), { entity: scope.bidder, lob: rfp.line_of_business }),
      bidder: COMPANY[scope.bidder],
      client: clientOf(rfp),
      ...(BRANDED.has(scope.bidder) ? { branded_bidder: true as const } : {}),
      ...(rfp.drafting_notes?.trim() ? { drafting_notes: { source_object_type: "drafting_notes", source_object_id: rfp.rfp_id, text: rfp.drafting_notes.trim() } } : {}),
      ...(hasBidContext(context) ? { bid_context: context } : {}),
      ...(basis ? { summary: { kind: basis.kind, answers_so_far: basis.answers } } : {}),
      ...(revising && input.revise ? { revision: revisionInput(revising, input.revise.notes) } : {}),
      ...(headings ? { part_headings: true as const } : {}),
      // D-515: a summary or a letter keeps its own shape at either speed.
      ...(!kind && speedFor(db, rfp).speed === "full" ? { speed: "full" as const } : {}),
      drafting_rule: draftingRuleLines(certificationsForRfp(db, input.rfp_id)),
    },
    {
      rfp_id: input.rfp_id,
      correlation_id: input.correlation_id,
      retrieval_snapshot_id: snapshot.retrieval_snapshot_id,
      source_reference_ids: frozen.ids,
    },
  );
  const usage = { cost_usd: run.usage.cost_usd ?? 0, input_tokens: run.usage.input_tokens, output_tokens: run.usage.output_tokens };
  if (run.output.status !== "ok" || !run.output.result) {
    const failure = run.output.failure;
    // The decline is kept, so a batch run skips this question instead of paying for it again.
    const reason = failure?.summary?.trim() || "The model returned no draft.";
    if (!revising && !input.note) recordDecline(db, input, { reason_code: failure?.reason_code ?? "no_draft", reason, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id });
    return {
      status: "skipped",
      reason,
      ...empty,
      retrieval_snapshot_id: snapshot.retrieval_snapshot_id,
      ai_run_id: run.ai_run_id,
      stale_source_ids,
      ...usage,
    };
  }

  const result = run.output.result;
  const { claims, rejected, unsupported } = enforceFrozenCitations(result.claims, frozen.ids);
  // D-045: library answers carry a client merge field and, now and then, a blank nobody filled.
  // The draft gets the buyer's name; a blank that survives is listed for the reviewer.
  const filled = withoutFigures(fillClientField(withYesNoSupport(bracketMarkers(result.response_text), claims, requirement.response_type), rfp.issuer_name));
  // D-424: bold titles the model still wrote become headings, unless the answer being revised already had one (a person chose it).
  const titled = headings && !(revising && hasBoldTitles(revising.response_text)) ? boldTitlesToHeadings(filled) : { text: filled, made: 0 };
  // D-514: a short answer reads as one paragraph, so the model's headings in one go (never a person's: a revision that had them keeps them).
  const drafted = revising && /^#{1,3} \S/m.test(revising.response_text) ? titled.text : withoutShortHeadings(titled.text).text;
  // D-233: the drafter never adds or drops a graphic; each one the answer has stays after the same paragraph.
  const standing = currentResponse(db, input.requirement_id);
  // D-651: the buyer's table, whole. A revision of an answer where a person changed the table leaves it as they made it.
  const fitted = table && !(revising && !holdsTable(table, revising.response_text)) ? fitTable(table, drafted) : { text: drafted, notes: [] };
  const response_text = standing ? keepFigures(standing.response_text, fitted.text) : fitted.text;
  const blanks = blanksIn(response_text).map((b) => `The draft still has a blank to fill before it goes out: ${b}`);
  const asides = metaTalkIn(response_text).map((m) => `The draft talks about its sources instead of to the buyer: "${m}"`);
  const cited = [...new Set(claims.flatMap((c) => c.source_ids))];
  // One source_references row per cited item; the whole library answer is the locator.
  const byId = new Map(frozen.used.map((s) => [s.content_item_id, s] as const));
  const sources = cited.map((content_item_id) => ({
    ...sourceObjectFor(content_item_id),
    locator_value: byId.get(content_item_id)?.title ?? content_item_id,
    checksum: byId.get(content_item_id)?.content_hash ?? null,
  }));
  const unsupported_inferences = [...result.unsupported_inferences, ...unsupported, ...blanks, ...asides, ...fitted.notes];

  if (input.note) {
    const written = writeNoteVersion(db, {
      rfp_id: input.rfp_id,
      requirement_id: input.requirement_id,
      note_text: response_text,
      source_content_item_ids: cited,
      claims,
      ai_run_id: run.ai_run_id,
      by: turnPerson(),
      correlation_id: input.correlation_id,
    });
    if (!written.ok) return { status: "skipped", reason: written.error, ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, stale_source_ids, ...usage };
    return { status: "ok", ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, rejected_source_ids: rejected, stale_source_ids, ...usage };
  }

  const proposing = revising && input.revise?.propose;
  if (proposing) {
    if (response_text.trim() === revising.response_text.trim()) return { status: "skipped", reason: "The answer already reads that way.", ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, stale_source_ids, ...usage };
    const vetoed = proposing.vet?.(response_text);
    if (vetoed) return { status: "skipped", reason: vetoed, ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, stale_source_ids, ...usage };
    propose(db, {
      rfp_id: input.rfp_id,
      // The drafting notes' pass by default; Ask's revisions say they came from chat.
      source: proposing.source ?? "notes",
      actor_id: proposing.actor_id,
      batch_id: proposing.batch_id,
      proposals: [
        {
          target_type: "response_item",
          target_id: input.requirement_id,
          base_version: revising.version,
          base_text: revising.response_text,
          current_version: revising.version,
          proposed_text: response_text,
          reason: proposing.reason,
          ai_run_id: run.ai_run_id,
          provenance: { retrieval_snapshot_id: snapshot.retrieval_snapshot_id, source_content_item_ids: cited, sources, claims, unsupported_inferences },
        },
      ],
    });
    return { status: "ok", proposed: true, ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, rejected_source_ids: rejected, stale_source_ids, ...usage };
  }

  const captured_at = new Date().toISOString();
  // The next number is always one past the highest, so a redraft never reuses one.
  const previous = db
    .select()
    .from(response_items)
    .where(eq(response_items.requirement_id, input.requirement_id))
    .orderBy(desc(response_items.version))
    .get();
  const profile: ConfidenceProfile = result.confidence_profile;
  const routing = routingFor(profile, policy, { claims: claims.length });

  // The sources, the answer and its event land together, or not at all when a save beat this one to the number.
  const written = writeVersion(db, { requirement_id: input.requirement_id, open: previous?.version }, () => {
    const refIds = sources.map((source) => db.insert(source_references).values({ ...source, locator_type: "whole_document", evidence_text: null, captured_at, captured_by: "draft.draftResponse" }).returning().get().source_reference_id);

    const row = db
      .insert(response_items)
      .values({
        rfp_id: input.rfp_id,
        requirement_id: input.requirement_id,
        version: nextVersionNumber(db, input, previous?.version),
        response_text,
        // D-563: a redraft writes the words; the row's other cells keep what a person filled in.
        ...carriedFields(previous),
        status: routing.status,
        source_content_item_ids: cited,
        source_reference_ids: refIds,
        claims,
        confidence_profile: profile,
        unsupported_inferences,
        required_domain_reviews: [...new Set([...result.required_domain_reviews, ...routing.required_reviews])],
        retrieval_snapshot_id: snapshot.retrieval_snapshot_id,
        ai_run_id: run.ai_run_id,
        change_history: previous ? [{ at: captured_at, actor_id: "draft.draftResponse", action: revising ? "revised" : "redrafted", from_version: previous.version }] : [],
      })
      .returning()
      .get();

    // Drafted in an Ask turn, the draft is the person's, with what Undo this turn checks before withdrawing it.
    const by = turnPerson();
    recordEvent(db, {
      correlation_id: input.correlation_id,
      rfp_id: input.rfp_id,
      event_type: "response_item.drafted",
      actor_type: by ? "user" : "system",
      actor_id: by ?? "draft.draftResponse",
      new_state: routing.status,
      related_object_type: "response_item",
      related_object_id: row.response_item_id,
      metadata: {
        requirement_id: input.requirement_id,
        version: row.version,
        cited_source_count: cited.length,
        rejected_source_ids: rejected,
        stale_source_ids,
        required_reviews: routing.required_reviews,
        ...(titled.made ? { bold_titles_made_headings: titled.made } : {}),
        ...(revising && input.revise ? { revised_from: revising.version, notes: input.revise.notes.map(noteRecord) } : {}),
        ...draftedCheck(db, input.requirement_id, response_text),
        // D-567: how many covered rows the draft read, of how many the answer covers, so a cut shows.
        ...(covered.of ? { covered_read: covered.read, covered_of: covered.of } : {}),
      },
    });

    db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, input.requirement_id)).run();
    return row;
  });
  if (!written.ok) {
    return { status: "skipped", reason: written.error, ...empty, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, stale_source_ids, ...usage };
  }
  const row = written.value;

  return { status: "ok", response_item: row, retrieval_snapshot_id: snapshot.retrieval_snapshot_id, ai_run_id: run.ai_run_id, rejected_source_ids: rejected, stale_source_ids, ...usage };
}

/**
 * What every draft records for its withdrawal: the text it left, and the question's status before
 * it, which Undo this turn or Take back this run (D-506) checks and puts back. Read before the
 * question is marked drafted.
 */
export function draftedCheck(db: Db, requirement_id: string, text: string): { text_sha256: string; requirement_status_before: string | null } {
  const before = db.select({ status: requirements.status }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get()?.status;
  return { text_sha256: sha256Hex(text), requirement_status_before: before ?? null };
}

/**
 * The drafter's open questions, read back out of the `ai_runs` row the gateway
 * already wrote. No column and no second table for them (AGENTS.md rule 4);
 * the review module turns them into AI-TASK-011 expert questions.
 */
export function openQuestionsFor(db: Db, ai_run_id: string | null): string[] {
  if (!ai_run_id) return [];
  return openQuestionsIn(db.select({ output: ai_runs.output }).from(ai_runs).where(eq(ai_runs.ai_run_id, ai_run_id)).get()?.output);
}

/** The same, for many runs in one read (the Draft page and the clean list read every answer): run id → its open questions. */
export function openQuestionsByRun(db: Db, ai_run_ids: ReadonlyArray<string | null>): Map<string, string[]> {
  const ids = [...new Set(ai_run_ids.filter((x): x is string => !!x))];
  const out = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += 500)
    for (const r of db.select({ id: ai_runs.ai_run_id, output: ai_runs.output }).from(ai_runs).where(inArray(ai_runs.ai_run_id, ids.slice(i, i + 500))).all()) out.set(r.id, openQuestionsIn(r.output));
  return out;
}

function openQuestionsIn(stored: unknown): string[] {
  // The gateway wraps the task output: ai_runs.output = { result: <task output>, injection_hints }.
  const output = stored as { result?: { result?: { open_questions?: string[]; gaps?: Array<{ blanks: Array<{ question: string }> }> } } } | null | undefined;
  const result = output?.result?.result;
  // D-423: a kept best guess carries its run; what it leaves open is its blanks.
  return result?.open_questions ?? result?.gaps?.flatMap((g) => g.blanks.map((b) => b.question)) ?? [];
}

/** Current draft for a requirement: highest version. */
export function currentDraft(db: Db, requirement_id: string): ResponseItemRow | undefined {
  return db
    .select()
    .from(response_items)
    .where(eq(response_items.requirement_id, requirement_id))
    .orderBy(desc(response_items.version))
    .get();
}

export function draftVersions(db: Db, rfp_id: string, requirement_id: string): ResponseItemRow[] {
  return db
    .select()
    .from(response_items)
    .where(and(eq(response_items.rfp_id, rfp_id), eq(response_items.requirement_id, requirement_id)))
    .orderBy(desc(response_items.version))
    .all();
}
