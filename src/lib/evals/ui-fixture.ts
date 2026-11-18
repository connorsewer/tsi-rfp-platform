import { eq } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { recordEvent, type WorkflowEventInput } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { wrapUntrusted } from "@/lib/ai-gateway/trust-boundary";
import { reindexAll } from "@/lib/retrieve/fts";
import { fixtureRegistryRows } from "@/lib/retrieve/import/facts-registry";

/**
 * The UI fixture (`scripts/seed-ui-fixture.ts`), as a function the Ask fixture builds on. It reads
 * the prototype snapshot (`docs/ui/prototypes/data.js`, extracted read-only from the demo db,
 * relative to the working directory) so the UI can render where Nikki's files and the
 * 3,520-item library aren't available: a cloud session, CI, a fresh clone. Nothing calls a model.
 *
 * What it holds: the 3 demo RFPs, Saskatchewan at drafting with 84 requirements, 33 unresolved
 * gates, 19 extracted fields, a decision, a tier, a plan, answer 4.01 at version 2 approved over
 * flags, one SME question awaiting response, the 20 frozen sources plus the top 60 library items,
 * 4 intake items, one facts row. The ids it mints are random, as they always were.
 */
export interface UiFixture {
  /** Saskatchewan Government Insurance RFP 26-26, at drafting with a pursue decision. */
  sgi_rfp_id: string;
  /** Denver Health, waiting on a pursue decision. */
  denver_rfp_id: string;
  /** All three demo RFPs, in the snapshot's order. */
  rfp_ids: string[];
  intake_event_ids: string[];
  /** Answer 4.01 on SGI: its question, version 1 (drafted) and version 2 (approved over flags). */
  answer_401: { requirement_id: string; v1: string; v2: string };
  library_items: number;
  requirements: number;
  gates: number;
}

type Json = Record<string, unknown>;
type ResponseInsert = typeof S.response_items.$inferInsert;

/** The parts of the prototypes' `data.js` snapshot the fixture reads. */
interface PrototypeData {
  rfp: Json;
  rfps: Json[];
  reqs: Json[];
  fields: Json[];
  library: { top: unknown[] };
  sme: Array<{ subject: string; due_at: string }>;
  answer: {
    requirement: { id: string; text: string };
    sources: Json[];
    text: string;
    claims: NonNullable<ResponseInsert["claims"]>;
    confidence: ResponseInsert["confidence_profile"];
    flags: NonNullable<ResponseInsert["governance_flags"]>;
    risk: ResponseInsert["risk_score"];
    approved_at: string;
    approved_by: string;
  };
}

export function seedUiFixture(db: Db): UiFixture {
  const sandbox: { window: { DATA?: Json } } = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), "docs/ui/prototypes/data.js"), "utf8"), sandbox);
  const D = sandbox.window.DATA as unknown as PrototypeData;

  const NIKKI = "nikki.parker";
  const SGI = D.rfp.rfp_id as string;
  const hash = (s: string) => Buffer.from(s).toString("base64url").slice(0, 16);

  const dani = crypto.randomUUID();
  db.insert(S.people)
    .values([
      { person_id: dani, name: "Danielle (Dani) Smathers", title: "Manager, Client Audits", department: "Compliance" },
      { person_id: crypto.randomUUID(), name: "Joanna Budish", title: "Chief Compliance Officer", department: "Compliance" },
      { person_id: crypto.randomUUID(), name: "Neil Carter", title: "Director, Information Security", department: "IT" },
      // D-447: the fixture acts as Nikki, so she is on People, as she is live; her presses read as hers, not Signet's.
      { person_id: NIKKI, name: "Nikki Parker" },
    ])
    .onConflictDoNothing()
    .run();

  type Item = { id: string; title: string; content_type: string; trust_status: string; usage_count: number | null; last_used_at: string | null; lob: string[]; topic: string[]; origin: string; body: string; last_reviewed_at: string | null };
  const items = new Map<string, Item>();
  for (const i of D.library.top as Item[]) items.set(i.id, i);
  for (const s of D.answer.sources as Array<Json>) {
    const id = s.content_item_id as string;
    if (items.has(id)) continue;
    items.set(id, {
      id, title: s.title as string, content_type: "atomic_answer", trust_status: s.trust_status as string,
      usage_count: (s.usage_count as number) ?? null, last_used_at: null, lob: (s.lob as string[]) ?? [], topic: (s.topic as string[]) ?? [],
      origin: "responsive_export", body: (s.body as string) ?? "", last_reviewed_at: null,
    });
  }
  // A few items in the other trust states so every chip family renders.
  const extraStates = ["review_needed", "review_needed", "review_needed", "reference_only", "approved_trusted", "stale"];
  [...items.values()].slice(20, 20 + extraStates.length).forEach((i, n) => (i.trust_status = extraStates[n]));
  // The prototype snapshot cut bodies at 420 characters, mid-word. The full text isn't in the
  // snapshot, so end each cut body at its last whole sentence (or word) rather than mid-word.
  function wholeBody(body: string): string {
    if (body.length < 400 || /[.!?)"”:]\s*$/.test(body)) return body;
    const sentence = Math.max(body.lastIndexOf(". "), body.lastIndexOf(".\n"), body.lastIndexOf("? "));
    if (sentence > body.length * 0.4) return body.slice(0, sentence + 1);
    return `${body.slice(0, body.lastIndexOf(" ")).replace(/[,;:\s]+$/, "")}…`;
  }
  const snapHash = new Map((D.answer.sources as Array<Json>).map((s) => [s.content_item_id as string, s.content_hash as string]));
  db.insert(S.content_items)
    .values(
      [...items.values()].map((i) => ({
        content_item_id: i.id, title: i.title, content_type: i.content_type as never, content_text_or_reference: wholeBody(i.body) || i.title,
        content_hash: snapHash.get(i.id) ?? hash(i.title + i.body), trust_status: i.trust_status as never,
        line_of_business_tags: i.lob, domain_tags: i.topic, origin: i.origin, origin_ref: `row ${Math.abs(hash(i.id).charCodeAt(0))}`,
        usage_count: i.usage_count, last_used_at: i.last_used_at, last_reviewed_at: i.last_reviewed_at,
        approver_id: i.trust_status === "approved_trusted" ? NIKKI : null,
      })),
    )
    .run();
  reindexAll(db);
  // The registry as the recon doc copied it verbatim, with the D1/D3 overlay in place of the two
  // rows it replaces, so the Facts registry page shows the real rows without the KB on disk and
  // no row says TSI holds HITRUST or ISO 27001.
  const recon = fs.readFileSync(path.join(process.cwd(), "docs/recon/library-structure-2026-09-22.md"), "utf8");
  const registryTable = recon.slice(recon.indexOf("**Full table, verbatim**"), recon.indexOf("## 5."));
  db.insert(S.facts_registry).values(fixtureRegistryRows(registryTable)).run();

  const intakeIds = [0, 1, 2, 3].map(() => crypto.randomUUID());
  db.insert(S.intake_events)
    .values(intakeIds.map((id, n) => ({
      intake_event_id: id, source_channel: "shared_mailbox" as const, sender_name: ["Bonfire", "Unity Health", "MERX", "Denver Health"][n],
      subject_line: ["New opportunity: Collections RFP", "Addendum 1", "Notice: AR outsourcing", "Pre-bid call"][n], received_datetime: `2026-09-2${n}T14:00:00.000Z`,
    })))
    .run();
  // One item the classifier has read, so the detail page has a reading, a suggestion and citations.
  db.update(S.intake_events)
    .set({ state: "classified", classification: "potential_fit", recommended_action: "route", recommended_line_of_business: "ARM", recommendation_confidence: 0.78, recommendation_rationale: "A public-sector bad-debt collections RFP from a health system, inside ARM's footprint. The notice names a questions deadline and a portal registration step, so it needs an owner before the package is downloaded." })
    .where(eq(S.intake_events.intake_event_id, intakeIds[1]))
    .run();
  recordEvent(db, {
    correlation_id: "fixture", intake_event_id: intakeIds[1], event_type: "intake_event.classified", previous_state: "received", new_state: "classified", actor_type: "system", actor_id: "intake.classifyIntake",
    event_at: "2026-09-21T14:02:00.000Z", reason: "Public-sector bad-debt collections RFP, inside ARM's footprint.",
    metadata: { classification: "potential_fit", recommended_action: "route", citations: [{ source_object_type: "email", source_object_id: intakeIds[1], locator_type: "line_range", locator_value: "body, line 4", evidence_text: "Unity Health invites proposals for bad-debt and early-out collection services." }] },
  });
  for (const r of D.rfps as Array<Json>) {
    const full = r.rfp_id === SGI ? D.rfp : r;
    db.insert(S.rfp_opportunities)
      .values({
        rfp_id: r.rfp_id as string, rfp_name: r.rfp_name as string, issuer_name: r.issuer_name as string,
        solicitation_number: (full.solicitation_number as string) ?? null, line_of_business: (full.line_of_business as never) ?? "OTHER",
        lifecycle_state: r.lifecycle_state as never, support_tier: (r.support_tier as never) ?? null, submission_deadline: (r.submission_deadline as string) ?? null,
        package_completeness_state: r.rfp_id === SGI ? "complete_attested" : "not_started", decision_state: r.rfp_id === SGI ? "pursue" : "not_started",
        work_started_before_decision: r.rfp_id === SGI,
      } as never)
      .run();
  }

  const pkgItem = crypto.randomUUID();
  db.insert(S.package_items)
    .values({ package_item_id: pkgItem, rfp_id: SGI, source_type: "portal_download", original_filename: "Appendix E - Questionnaire.xlsx", normalized_display_name: "Appendix E (questionnaire)", captured_by: NIKKI, storage_reference: "fixture", document_type: "questionnaire", text_extracted_at: new Date().toISOString() })
    .run();

  const reqIds: string[] = [];
  // D-429: the prototype lists section 3 before section 2; the stored order (which every page reads) goes
  // by section, as the questionnaire numbers them. Rows keep their sheet rows.
  const section = (r: Json) => Number(String(r.label).split(".")[0]);
  const place = new Map([...(D.reqs as Array<Json>)].sort((a, b) => section(a) - section(b)).map((r, i) => [r, i] as const));
  (D.reqs as Array<Json>).forEach((r, n) => {
    const row = n + 2;
    const chunk = crypto.randomUUID();
    db.insert(S.document_chunks).values({ chunk_id: chunk, package_item_id: pkgItem, rfp_id: SGI, ordinal: n, locator_type: "cell", locator_value: `Questions!B${row}`, text: r.text as string, char_count: (r.text as string).length } as never).run();
    const ref = db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: pkgItem, locator_type: "cell", locator_value: `Questions!B${row}`, evidence_text: r.text as string, captured_by: "fixture.seed" } as never).returning().get();
    db.insert(S.requirements)
      .values({
        requirement_id: r.id as string, rfp_id: SGI, ordinal: place.get(r)!, requirement_text: r.text as string, normalized_requirement: r.text as string,
        category: r.category as string, kind: r.kind as never, mandatory_level: r.mand as never, source_label: r.label as string,
        answer_slot: r.slot ? { sheet: "Appendix E", cell: `F${row}` } : null, source_reference_ids: [ref.source_reference_id],
      })
      .run();
    reqIds.push(r.id as string);
  });
  const mandatory = (D.reqs as Array<Json>).filter((r) => r.mand === "mandatory").slice(0, 33);
  db.insert(S.requirement_gates)
    .values(mandatory.map((r, n) => ({
      rfp_id: SGI, requirement_id: r.id as string, gate_category: r.category as string,
      system_classification: (n < 2 ? "conditional_candidate" : "pass_candidate") as never, system_rationale: "Mandatory requirement; the library has matching answers.", confidence: 0.7,
    })))
    .run();
  db.insert(S.extracted_fields)
    .values((D.fields as Array<Json>).map((f) => ({
      rfp_id: SGI, field_name: f.field_name as string, extracted_value: (f.value as string) ?? null, confidence: f.confidence as number,
      status: f.status as never, human_value: f.confirmed_by ? (f.value as string) : null, confirmed_by: (f.confirmed_by as string) ?? null,
    })))
    .run();

  const pkgRun = crypto.randomUUID();
  db.insert(S.ai_runs)
    .values({ ai_run_id: pkgRun, rfp_id: SGI, correlation_id: "fixture", task_id: "AI-TASK-006", task_version: "1", kind: "generate", provider: "openai", model_id: "gpt-6-sol", tier: "reasoning", prompt_hash: "fixture", schema_version: "1", input_tokens: 21000, output_tokens: 3000, cost_usd: 0.31, latency_ms: 42000, status: "ok" } as never)
    .run();
  // Summaries in the task-006 shape, so the Decision column has rows to read. Fixture text, not the demo run's.
  const cite = (locator: string) => [{ source_object_type: "package_item", source_object_id: pkgItem, locator_type: "cell", locator_value: locator, evidence_text: null }];
  const decisionPkg = db
    .insert(S.triage_decision_packages)
    .values({
      rfp_id: SGI, package_completeness_summary: "Attested.", executive_summary: "Strong fit for Canadian collections. Two mandatory gates read as conditional and the questions deadline could not be found, so the package suggests diligence before a pursue.",
      gate_summary: { classification: "conditional_candidate", blockers: [], conditions: [{ text: "Canadian data residency for collections records", citations: cite("Questions!B2") }, { text: "Provincial collection agency licence in Saskatchewan", citations: cite("Questions!B3") }] },
      attractiveness_summary: { level: "unknown", positive_factors: [{ text: "Existing Canadian collections footprint", citations: [] }], concerns: [{ text: "Contract value is not stated in the package", citations: [] }] },
      delivery_feasibility_summary: { level: "feasible_with_conditions", factors: [{ text: "30 days to the deadline with 84 requirements", citations: [] }], days_remaining: 30 },
      risk_summary: { level: "high", risks: [{ text: "No questions deadline in the package yet; clarifications may already be closed", citations: [] }] },
      missing_information: ["Clarifying question deadline", "Estimated contract value"],
      material_assumptions: ["The Saskatchewan licence can be in place by contract start"],
      dimension_scores: { eligibility: 3.1, attractiveness: 2.81, delivery_feasibility: 2.38 },
      required_decision_owner_id: NIKKI, decision_due_at: "2026-09-24T04:47:00.000Z", generated_at: "2026-09-22T04:47:00.000Z",
      recommended_decision: "needs_diligence", recommended_support_tier: "standard", recommendation_confidence: 0.64, ai_run_id: pkgRun,
    })
    .returning()
    .get();
  // Denver Health waits on a pursue decision, so the pursue form has somewhere to render.
  const DENVER = (D.rfps as Array<Json>).find((r) => String(r.rfp_name).startsWith("Denver"))?.rfp_id as string;
  db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending", decision_state: "owner_review_needed" } as never).where(eq(S.rfp_opportunities.rfp_id, DENVER)).run();
  db.insert(S.triage_decision_packages)
    .values({
      rfp_id: DENVER, package_completeness_summary: "Not attested.", executive_summary: "AR outsourcing for a public health system. The package suggests a pursue with conditions on insurance limits.",
      gate_summary: { classification: "conditional_candidate", blockers: [], conditions: [{ text: "Professional liability of 5 million per claim", citations: [] }] },
      attractiveness_summary: { level: "high", positive_factors: [{ text: "Healthcare AR is a core line", citations: [] }], concerns: [] },
      delivery_feasibility_summary: { level: "feasible", factors: [], days_remaining: null },
      risk_summary: { level: "moderate", risks: [{ text: "No submission deadline in the package yet", citations: [] }] },
      dimension_scores: { eligibility: 3.4, attractiveness: 4.1, delivery_feasibility: 3.6 },
      required_decision_owner_id: NIKKI, decision_due_at: "2026-09-25T18:00:00.000Z",
      recommended_decision: "conditional_pursue", recommended_support_tier: "standard", recommendation_confidence: 0.82,
    })
    .run();
  db.insert(S.bid_decisions)
    .values({ rfp_id: SGI, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: NIKKI, rationale: "Existing Canadian collections footprint.", system_recommendation: "needs_diligence", decision_package_id: decisionPkg.decision_package_id, override_flag: true, override_reason: "Existing Canadian collections footprint.", next_action: "Assign a tier" })
    .run();
  db.insert(S.support_tier_assignments)
    .values({ rfp_id: SGI, recommended_tier: "standard", assigned_tier: "white_glove", assigned_by: NIKKI, override_flag: true, override_reason: "Strategic account." })
    .run();
  db.insert(S.project_milestones)
    .values([
      { rfp_id: SGI, milestone_type: "kickoff", title: "Kick-off", planned_at: "2026-09-23T15:00:00.000Z" },
      { rfp_id: SGI, milestone_type: "gates", title: "Gate decisions", planned_at: "2026-09-25T21:00:00.000Z" },
      { rfp_id: SGI, milestone_type: "drafting", title: "First drafts complete", planned_at: "2026-10-09T21:00:00.000Z" },
      { rfp_id: SGI, milestone_type: "submission", title: "Submission", planned_at: "2026-10-22T20:00:00.000Z", source_deadline: true },
    ])
    .run();
  db.insert(S.tasks)
    .values([
      ["gate_review", "Decide the two conditional gates", "rfp_lead", "2026-09-23", "2026-09-25", 2, 4],
      ["sme_input", "InfoSec answers for section 4", "sme_infosec", "2026-09-24", "2026-10-02", 6, 10],
      ["drafting", "Draft the questionnaire answers", "proposal_writer", "2026-09-24", "2026-10-09", 24, 40],
      ["pricing", "Pricing schedule", "sme_pricing", "2026-10-01", "2026-10-12", 8, 16],
      ["final_qa", "Final read and forms", "rfp_lead", "2026-10-15", "2026-10-20", 6, 10],
    ].map(([task_type, title, owner_role, start, due, lo, hi]) => ({ rfp_id: SGI, task_type: task_type as string, title: title as string, owner_role: owner_role as string, start_at: `${start}T15:00:00.000Z`, due_at: `${due}T21:00:00.000Z`, effort_hours_low: lo as number, effort_hours_high: hi as number })) as never)
    .run();

  const A = D.answer;
  const req401 = A.requirement.id as string;
  const snapId = hash("snapshot-" + req401) + hash(req401);
  db.insert(S.retrieval_snapshots)
    .values({
      retrieval_snapshot_id: snapId, rfp_id: SGI, requirement_id: req401, query: A.requirement.text,
      source_set: (A.sources as Array<Json>).map((s) => ({ content_item_id: s.content_item_id as string, content_hash: s.content_hash as string, rank: s.rank as number, lexical_rank: s.lexical_rank as number, score: (s.score as number) ?? null, title: s.title as string, trust_status: s.trust_status as string, usage_count: (s.usage_count as number) ?? null })),
    })
    .run();
  const draftRun = crypto.randomUUID();
  db.insert(S.ai_runs)
    .values({ ai_run_id: draftRun, rfp_id: SGI, correlation_id: "fixture", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "gpt-6-sol", tier: "reasoning", prompt_hash: "fixture-draft", schema_version: "1", retrieval_snapshot_id: snapId, input_tokens: 14200, output_tokens: 1900, cost_usd: 0.1, latency_ms: 31000, status: "ok" } as never)
    .run();
  // D-194 3d: the prompt it was sent, so the run's evidence lists what the draft read.
  db.insert(S.prompts)
    .values({
      prompt_hash: "fixture-draft",
      task_id: "AI-TASK-009",
      task_version: "1",
      system_hash: "fixture",
      user: wrapUntrusted([
        { source_object_type: "kickoff_answer", source_object_id: "kickoff-problem", text: "What problem are we solving?\nClaims staff cannot see who changed a policy record." },
        { source_object_type: "kickoff_answer", source_object_id: "kickoff-solution", text: "What is our solution?\nRole-based access with quarterly reviews." },
        { source_object_type: "win_themes", source_object_id: "win-themes", text: "- Canadian data residency\n- Audited access reviews\n- Local support hours" },
        { source_object_type: "buyer_answer_whole_rfp", source_object_id: "fixture-buyer-answer", text: "TSI asked: Is pricing in CAD?\nThe buyer answered: Yes." },
      ]),
    })
    .run();
  const v1Text = (A.text as string).split(/\n\n/).filter((p: string) => !/4,900|HITRUST/.test(p)).join("\n\n");
  const cited = [...new Set((A.claims as Array<{ source_ids: string[] }>).flatMap((c) => c.source_ids))];
  const v1 = crypto.randomUUID();
  db.insert(S.response_items)
    .values({ response_item_id: v1, rfp_id: SGI, requirement_id: req401, version: 1, response_text: v1Text, status: "drafted", source_content_item_ids: cited, claims: A.claims.filter((c: { claim_text: string }) => !/4,900|HITRUST/.test(c.claim_text)), confidence_profile: A.confidence, governance_flags: A.flags.filter((f: { kind: string }) => f.kind === "trust_status"), retrieval_snapshot_id: snapId, ai_run_id: draftRun, created_at: "2026-09-22T04:50:00.000Z" })
    .run();
  const v2 = crypto.randomUUID();
  db.insert(S.response_items)
    .values({ response_item_id: v2, rfp_id: SGI, requirement_id: req401, version: 2, response_text: A.text, status: "approved", source_content_item_ids: cited, claims: A.claims, confidence_profile: A.confidence, governance_flags: A.flags, risk_score: A.risk, retrieval_snapshot_id: snapId, ai_run_id: draftRun, edited_by: NIKKI, edited_at: "2026-09-22T04:53:00.000Z", owner_approved_by: A.approved_by, owner_approved_at: A.approved_at, created_at: "2026-09-22T04:53:00.000Z" })
    .run();
  // The draft records a source reference for each entry it cites, as draft.draftResponse does, so the entry's
  // "Cited in drafts" card agrees with "Drafts that looked at it" (D-256).
  const titles = new Map((A.sources as Array<Json>).map((s) => [s.content_item_id as string, s] as const));
  for (const id of cited.filter((c) => titles.has(c)))
    db.insert(S.source_references)
      .values({ source_object_type: "content_item", source_object_id: id, locator_type: "whole_document", locator_value: titles.get(id)!.title as string, checksum: (titles.get(id)!.content_hash as string) ?? null, evidence_text: null, captured_at: "2026-09-22T04:50:00.000Z", captured_by: "draft.draftResponse" } as never)
      .run();

  db.insert(S.sme_questions)
    .values({ rfp_id: SGI, requirement_id: req401, response_item_id: v2, domain: "information_security", sme_person_id: dani, subject: D.sme[0].subject, body: "Please confirm MFA coverage for all administrative access and list any service-account exceptions.", status: "awaiting_response", dispatch_approved_by: NIKKI, dispatch_approved_at: "2026-09-22T04:54:40.000Z", due_at: D.sme[0].due_at })
    .run();
  const ev = (event_type: WorkflowEventType, extra: Partial<WorkflowEventInput> = {}) =>
    recordEvent(db, { correlation_id: "fixture", rfp_id: SGI, event_type, actor_type: "user", actor_id: NIKKI, ...extra });
  ev("portal_checklist.attested", { event_at: "2026-09-22T04:46:30.000Z" });
  ev("ai_run.completed", { actor_type: "system", actor_id: "ai-gateway", related_object_type: "ai_run", related_object_id: pkgRun, event_at: "2026-09-22T04:46:58.000Z", metadata: { task_id: "AI-TASK-006", status: "ok" } });
  ev("decision_package.generated", { actor_type: "system", actor_id: "decide.generateDecisionPackage", event_at: "2026-09-22T04:47:00.000Z" });
  ev("extraction.requirements_recorded", { actor_type: "system", actor_id: "extract.run", event_at: "2026-09-22T04:47:30.000Z", metadata: { read: "Appendix E (questionnaire) and pages 1 to 77 of Additional Documents.pdf, the first 180,000 characters" } });
  ev("bid_decision.recorded", { event_at: "2026-09-22T04:48:00.000Z", reason: "Canadian public-sector collections inside our footprint; the two conditional gates are covered by the Regina office.", metadata: { decision: "pursue", recommended_decision: "needs_diligence", lane: "standard_owner_decision" } });
  ev("support_tier.overridden", { event_at: "2026-09-22T04:48:30.000Z" });
  ev("ai_run.completed", { actor_type: "system", actor_id: "ai-gateway", related_object_type: "ai_run", related_object_id: draftRun, event_at: "2026-09-22T04:49:58.000Z", metadata: { task_id: "AI-TASK-009", status: "ok" } });
  ev("response_item.drafted", { actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: v1, event_at: "2026-09-22T04:50:00.000Z" });
  ev("response_item.edited", { related_object_type: "response_item", related_object_id: v2, event_at: "2026-09-22T04:53:00.000Z" });
  ev("response_item.approved", {
    related_object_type: "response_item", related_object_id: v2, event_at: A.approved_at, previous_state: "drafted", new_state: "approved",
    reason: "Compliance (Budish) confirmed the HITRUST line is removed before submission.",
    metadata: { requirement_id: req401, version: 2, override_reason: "Compliance (Budish) confirmed the HITRUST line is removed before submission.", overridden_flags: ["HITRUST certified"] },
  });
  ev("sme_question.dispatch_approved", { event_at: "2026-09-22T04:54:40.000Z" });
  recordEvent(db, { correlation_id: "fixture", event_type: "content.import_completed", actor_type: "system", actor_id: "retrieve.importAll", event_at: "2026-09-21T21:00:00.000Z" });

  return {
    sgi_rfp_id: SGI,
    denver_rfp_id: DENVER,
    rfp_ids: (D.rfps as Array<Json>).map((r) => r.rfp_id as string),
    intake_event_ids: intakeIds,
    answer_401: { requirement_id: req401, v1, v2 },
    library_items: items.size,
    requirements: reqIds.length,
    gates: mandatory.length,
  };
}
