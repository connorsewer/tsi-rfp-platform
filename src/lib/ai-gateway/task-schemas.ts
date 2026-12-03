import { z } from "zod";
import {
  ATTRACTIVENESS_LEVEL,
  CAPTURE_COMPLETENESS,
  EXTRACTED_FIELD_STATUS,
  FEASIBILITY_LEVEL,
  GATE_SYSTEM_CLASSIFICATION,
  INTAKE_CLASSIFICATION,
  INTAKE_RECOMMENDED_ACTION,
  LINE_OF_BUSINESS,
  MANDATORY_LEVEL,
  PURSUIT_DECISION,
  REQUIRED_FORM_KIND,
  REQUIRED_FORM_TIMING,
  RESPONSE_TYPE,
  SHEET_MARK,
  SUPPORT_TIER,
  VERSION_STATUS,
} from "@/lib/domain/enums";
import { CitedClaimSchema, SourceLocatorSchema } from "@/lib/domain/source-reference";
import { DELIVERABLE_KINDS, FIXED_PART_TYPES, OUTLINE_ITEM_KINDS } from "@/lib/response/kinds";

/**
 * Task-output schemas: what a model may produce, and nothing else. No ids, no timestamps, no
 * actor fields: the app maps these onto the Drizzle rows and adds the provenance envelope.
 * Every task can also return a structured failure instead of a result.
 */

export const TASK_SCHEMA_VERSION = "1.0.0";

const confidence = z.number().min(0).max(1);
const citations = z.array(SourceLocatorSchema);

const TaskFailureSchema = z.object({
  reason_code: z.enum([
    "missing_source",
    "incomplete_package",
    "schema_conflict",
    "permission_denied",
    "suspected_injection",
    "unsupported_action",
    "other",
  ]),
  summary: z.string(),
  missing_inputs: z.array(z.string()),
  required_human_action: z.string(),
});
export type TaskFailure = z.infer<typeof TaskFailureSchema>;

/** Wraps a result schema so a task can decline safely. */
export function taskOutput<T extends z.ZodTypeAny>(result: T) {
  return z.object({
    status: z.enum(["ok", "cannot_complete_safely"]),
    result: result.nullable(),
    failure: TaskFailureSchema.nullable(),
  });
}

// AI-TASK-001 intake_classifier
const IntakeClassificationSchema = z.object({
  classification: z.enum(INTAKE_CLASSIFICATION),
  recommended_action: z.enum(INTAKE_RECOMMENDED_ACTION).nullable(),
  recommended_line_of_business: z.enum(LINE_OF_BUSINESS).nullable(),
  /** D-041: the CRM's RFP Type picklist (IFB, ITB, ITN, RFI, RFP, RFQ, Sources Sought, Other), plus unknown. */
  rfx_type: z.enum(["rfp", "rfi", "rfq", "ifb", "itb", "itn", "sources_sought", "other", "unknown"]),
  urgency: z.enum(["low", "normal", "high", "urgent", "unknown"]),
  recommendation_confidence: confidence,
  recommendation_rationale: z.string(),
  /** Always true in the demo. Present so a reviewer sees the field. */
  human_review_required: z.boolean(),
  duplicate_candidate_note: z.string().nullable(),
  /** D-149. The bid's own title as the notice or its files state it, not the sender or the buyer. Null when none is stated. */
  rfp_title: z.string().nullable(),
  citations,
});
export const IntakeClassificationOutput = taskOutput(IntakeClassificationSchema);

// AI-TASK-002 package_inventory_analyzer
const PackageInventoryItemSchema = z.object({
  /** Verbatim. The app checks it matches an uploaded file. */
  original_filename: z.string(),
  normalized_display_name: z.string(),
  /** e.g. solicitation, questionnaire, pricing_form, submission_form, addendum, terms, reference. */
  document_type: z.string(),
  version_status: z.enum(VERSION_STATUS),
  required_for_response: z.boolean(),
  capture_completeness: z.enum(CAPTURE_COMPLETENESS),
  rationale: z.string(),
});
const PackageInventorySchema = z.object({
  items: z.array(PackageInventoryItemSchema),
  /** Things the model expects in a package of this kind but did not see. */
  suspected_missing: z.array(z.string()),
});
export const PackageInventoryOutput = taskOutput(PackageInventorySchema);

// AI-TASK-003 metadata_extractor
/**
 * D-117. What the buyer says about the bid, read by the same call: the current
 * provider, their goals, what prompts the RFP, the volumes and how they score. They feed the
 * kick-off suggestions and the plan, never a date or a gate, so one the package doesn't state is
 * simply not kept (no "missing" row, nothing for a person to confirm).
 */
export const CONTEXT_FIELD_NAMES = ["incumbent", "objectives", "background", "service_volumes", "evaluation_criteria"] as const;
/**
 * The buyer's own contact for this solicitation, for the proposal letter's To block. Read from
 * the RFP, which names its contact better than the CRM record does (often "Generic Contact"). Like
 * the context fields, one the package doesn't state is simply not kept.
 */
export const BUYER_CONTACT_FIELD_NAMES = ["buyer_contact_name", "buyer_contact_title", "buyer_address", "buyer_city"] as const;
export const isContextField = (name: string) => (CONTEXT_FIELD_NAMES as readonly string[]).includes(name) || (BUYER_CONTACT_FIELD_NAMES as readonly string[]).includes(name);

/** Fields the demo extracts. Others may appear under `other_fields`. */
export const METADATA_FIELD_NAMES = [
  "issuer_name",
  "rfp_name",
  "solicitation_number",
  "release_datetime",
  "questions_deadline",
  "q_and_a_release_datetime",
  "pre_bid_datetime",
  "award_expected_datetime",
  "submission_deadline",
  "submission_timezone",
  "submission_method",
  "contract_term",
  "page_limit",
  "format_constraints",
  "required_artifacts",
  "line_of_business",
  "service_scope",
  "estimated_value",
  "insurance_minimums",
  "required_certifications",
  ...CONTEXT_FIELD_NAMES,
  ...BUYER_CONTACT_FIELD_NAMES,
] as const;

export const ExtractedFieldSchema = z.object({
  field_name: z.string(),
  /** Verbatim from the source. */
  extracted_value: z.string().nullable(),
  /** Normalized: ISO datetime, integer, or canonical string. JSON-encoded when structured. */
  normalized_value: z.string().nullable(),
  confidence,
  status: z.enum(EXTRACTED_FIELD_STATUS).exclude(["human_confirmed"]),
  /** Two or more citations when status is conflicting. */
  citations,
  notes: z.string().nullable(),
});
const MetadataExtractionSchema = z.object({
  fields: z.array(ExtractedFieldSchema),
});
export const MetadataExtractionOutput = taskOutput(MetadataExtractionSchema);

// AI-TASK-004 requirement_decomposer
export const DecomposedRequirementSchema = z.object({
  /** Stable within one output, e.g. "R-014". The app mints uuids and remaps parents. */
  temp_id: z.string(),
  parent_temp_id: z.string().nullable(),
  requirement_text: z.string().min(1),
  normalized_requirement: z.string().min(1),
  /** e.g. security, compliance, experience, pricing, implementation, reporting, legal, instructions. */
  category: z.string(),
  /** question = needs an answer; instruction = how to respond; boilerplate = no action; heading = a section title in the RFP's outline (D-174). */
  kind: z.enum(["question", "instruction", "boilerplate", "heading"]),
  /** For kind heading: 1 for a top-level section, 2 under it, 3 under that. Null for every other kind. */
  heading_level: z.number().int().min(1).max(4).nullable(),
  mandatory_level: z.enum(MANDATORY_LEVEL),
  response_type: z.enum(RESPONSE_TYPE),
  character_limit: z.number().int().min(0).nullable(),
  page_limit: z.number().min(0).nullable(),
  evaluation_weight: z.number().min(0).max(100).nullable(),
  /** Original label in the source, e.g. "3.2.1" or "Tab B row 7". */
  source_label: z.string().nullable(),
  citations,
});
const RequirementDecompositionSchema = z.object({
  requirements: z.array(DecomposedRequirementSchema),
  /** Submission artifacts named in the instructions (signed forms, pricing sheet). */
  required_artifacts: z.array(z.object({ name: z.string(), citations })),
});
export const RequirementDecompositionOutput = taskOutput(RequirementDecompositionSchema);

// AI-TASK-036 requirement_classifier
/**
 * Parsing step 2. The app cuts the file into passages; the model only says what each one is, by the
 * passage id it was given ("P12"). It never writes a requirement's words: the app copies them from
 * the passage, so an id the input didn't hold is refused.
 */
export const PASSAGE_KIND = ["question", "instruction", "heading", "boilerplate", "furniture"] as const;
const PassageClassSchema = z.object({
  id: z.string(),
  kind: z.enum(PASSAGE_KIND),
  /** For kind heading: 1 for a top-level section, 2 under it, and so on. Null for every other kind. */
  heading_level: z.number().int().min(1).max(4).nullable(),
  /** The heading or lead-in passage this one sits under, by id; null at the top. */
  parent: z.string().nullable(),
  /** An earlier passage whose requirement this one carries on (one clause the app cut in two); null otherwise. */
  continues: z.string().nullable(),
  mandatory_level: z.enum(MANDATORY_LEVEL),
  response_type: z.enum(RESPONSE_TYPE),
  character_limit: z.number().int().min(0).nullable(),
  page_limit: z.number().min(0).nullable(),
  evaluation_weight: z.number().min(0).max(100).nullable(),
  category: z.string(),
});
export type PassageClass = z.infer<typeof PassageClassSchema>;
const RequirementClassificationSchema = z.object({
  passages: z.array(PassageClassSchema),
  /** Submission artifacts the passages name (signed forms, pricing sheet), with the passages that name them. */
  required_artifacts: z.array(z.object({ name: z.string(), passages: z.array(z.string()) })),
});
export const RequirementClassificationOutput = taskOutput(RequirementClassificationSchema);

// AI-TASK-037 question_checker
/** Parsing step 2. The independent second read: is each passage something the response must answer? */
const QuestionCheckSchema = z.object({
  passages: z.array(z.object({ id: z.string(), kind: z.enum(["question", "instruction", "boilerplate"]) })),
});
export const QuestionCheckOutput = taskOutput(QuestionCheckSchema);

// AI-TASK-005 gate_assessor
const GateAssessmentSchema = z.object({
  requirement_id: z.string(),
  /** e.g. insurance, certification, geography, licensing, staffing, submission_condition, contractual. */
  gate_category: z.string(),
  system_classification: z.enum(GATE_SYSTEM_CLASSIFICATION),
  system_rationale: z.string(),
  confidence,
  citations,
});
const GateAssessmentsSchema = z.object({
  gates: z.array(GateAssessmentSchema),
});
export const GateAssessmentsOutput = taskOutput(GateAssessmentsSchema);

// AI-TASK-006 triage_decision_package_generator
const factor = z.object({ text: z.string(), citations });
const TriageDecisionPackageSchema = z.object({
  package_completeness_summary: z.string(),
  executive_summary: z.string(),
  gate_summary: z.object({
    classification: z.enum(GATE_SYSTEM_CLASSIFICATION),
    blockers: z.array(factor),
    conditions: z.array(factor),
  }),
  attractiveness_summary: z.object({
    level: z.enum(ATTRACTIVENESS_LEVEL),
    positive_factors: z.array(factor),
    concerns: z.array(factor),
  }),
  delivery_feasibility_summary: z.object({
    level: z.enum(FEASIBILITY_LEVEL),
    factors: z.array(factor),
    days_remaining: z.number().int().nullable(),
  }),
  risk_summary: z.object({
    level: z.enum(["low", "moderate", "high", "critical", "unknown"]),
    risks: z.array(factor),
  }),
  missing_information: z.array(z.string()),
  recommended_decision: z.enum(PURSUIT_DECISION),
  recommended_support_tier: z.enum(SUPPORT_TIER),
  recommendation_confidence: confidence,
  confidence_by_dimension: z.object({
    eligibility: confidence,
    attractiveness: confidence,
    delivery_feasibility: confidence,
  }),
  material_assumptions: z.array(z.string()),
  recommended_next_action: z.string(),
});
export const TriageDecisionPackageOutput = taskOutput(TriageDecisionPackageSchema);

// AI-TASK-007 support_tier_recommender
export const SupportTierRecommendationSchema = z.object({
  recommended_tier: z.enum(SUPPORT_TIER),
  rationale: z.string(),
  dimension_assessments: z.array(
    z.object({
      /** value, strategic_importance, complexity, risk, content_coverage, capacity */
      dimension: z.string(),
      level: z.string(),
      rationale: z.string(),
    }),
  ),
  deliverables: z.array(z.string()),
  capacity_impact: z.string(),
  confidence,
});
export const SupportTierRecommendationOutput = taskOutput(SupportTierRecommendationSchema);

// AI-TASK-008 kickoff_and_project_plan_generator
export const ProjectPlanSchema = z.object({
  /** Back-planned from the submission deadline. planned_at is ISO datetime. */
  milestones: z.array(
    z.object({
      milestone_type: z.string(),
      title: z.string(),
      planned_at: z.string(),
      /** Role, not a person: rfp_lead, proposal_writer, sme_infosec, executive_sponsor... */
      owner_role: z.string(),
      source_deadline: z.boolean(),
      rationale: z.string(),
    }),
  ),
  tasks: z.array(
    z.object({
      title: z.string(),
      task_type: z.string(),
      owner_role: z.string(),
      start_at: z.string(),
      due_at: z.string(),
      milestone_type: z.string().nullable(),
      effort_hours_low: z.number().min(0).nullable(),
      effort_hours_high: z.number().min(0).nullable(),
    }),
  ),
  assumptions: z.array(z.string()),
});
const ProjectPlanOutput = taskOutput(ProjectPlanSchema);

// AI-TASK-009 content_retrieval_and_response_draft
const ConfidenceProfileSchema = z.object({
  source_support: confidence,
  requirement_coverage: confidence,
  freshness: confidence,
  /** 1.0 = low risk, well controlled. */
  promise_risk: confidence,
  overall: confidence,
});
export type ConfidenceProfile = z.infer<typeof ConfidenceProfileSchema>;

const ResponseDraftSchema = z.object({
  response_text: z.string().min(1),
  /** Every material statement, with the frozen-source ids that support it. */
  claims: z.array(CitedClaimSchema),
  confidence_profile: ConfidenceProfileSchema,
  unsupported_inferences: z.array(z.string()),
  /** Domain names from the content taxonomy, e.g. information_security, legal. */
  required_domain_reviews: z.array(z.string()),
  /** Questions the drafter could not answer from the sources. Feeds AI-TASK-011. */
  open_questions: z.array(z.string()),
});
export const ResponseDraftOutput = taskOutput(ResponseDraftSchema);

// AI-TASK-011 sme_question_drafter (demo)
const SmeQuestionDraftSchema = z.object({
  /** Domain from the content taxonomy; the app routes to the SME list. */
  domain: z.string(),
  subject: z.string(),
  /** The email body Nikki will read before approving. Nothing sends. */
  body: z.string(),
  what_is_needed: z.string(),
  why_it_matters: z.string(),
  suggested_due_days: z.number().int().min(1).max(14),
});
export const SmeQuestionDraftOutput = taskOutput(SmeQuestionDraftSchema);

// AI-TASK-012 library_item_summarizer (D-020)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LibraryItemSummarySchema = z.object({
  /** One sentence a person scanning the library reads instead of the question or filename. */
  summary: z.string().max(200),
  /** Documents only: who issued it (auditor, insurer, agency), when the text says. */
  issuer: z.string().nullable(),
  /** Documents only: the last day it is valid, when the text states one. */
  valid_through: isoDate.nullable(),
  /** Documents only: the issue or effective date, when the text states one. */
  effective_date: isoDate.nullable(),
  /** D-045, answers only: the question the answer answers, as one plain question (the library's clean title). */
  question: z.string().max(160).nullable(),
});
export const LibraryItemSummaryOutput = taskOutput(LibraryItemSummarySchema);

// AI-TASK-038 picture_reader (D-234)
const PictureReadSchema = z.object({
  /** What the picture shows, in one plain sentence a writer reads instead of looking. */
  description: z.string().max(240),
  /** The words printed in the picture (names, titles, figures), in reading order, one line each; empty when it has none. */
  words: z.string().max(4000),
});
export const PictureReadOutput = taskOutput(PictureReadSchema);

// AI-TASK-013 query_expander (D-080)
const QueryExpansionSchema = z.object({
  /** Other words and short phrases an answer library might use for what the question asks. */
  terms: z.array(z.string().max(60)).max(20),
});
export const QueryExpansionOutput = taskOutput(QueryExpansionSchema);

// AI-TASK-028 outcome_notes_reader (D-118)
const OutcomeNotesReadSchema = z.object({
  kind: z.enum(["award_notice", "regret_notice", "debrief_notes", "other"]),
  final_outcome: z.enum(["won", "lost", "cancelled", "no_decision", "unknown"]),
  awarded_to: z.string().nullable(),
  loss_themes: z.array(z.string()),
  outcome_reason: z.string(),
  client_feedback: z.string(),
  what_worked: z.string(),
  what_to_change: z.string(),
  answer_marks: z.array(z.object({ requirement_id: z.string(), mark: z.enum(["reuse", "rework"]), note: z.string() })),
  /** D-194 3c: the award as the text words it, or null where it doesn't say. */
  award_value: z.string().nullable(),
  award_price: z.string().nullable(),
  award_bidders: z.number().int().nullable(),
});
export const OutcomeNotesReadOutput = taskOutput(OutcomeNotesReadSchema);

// AI-TASK-016 response_consistency_reader (D-119)
const RESPONSE_READ_KIND = ["conflict", "other_client", "wrong_entity"] as const;
const ResponseReadSchema = z.object({
  findings: z
    .array(
      z.object({
        kind: z.enum(RESPONSE_READ_KIND),
        /** One or two plain sentences: what differs or is wrong, and where. */
        summary: z.string().max(300),
        /** The question labels the finding is about, as given in the input. */
        labels: z.array(z.string().max(40)).min(1).max(6),
        /** The words from the answers that show it, each at most a sentence. */
        quotes: z.array(z.string().max(240)).max(4),
      }),
    )
    .max(25),
});
export const ResponseReadOutput = taskOutput(ResponseReadSchema);

// AI-TASK-034 drafting_consistency_editor (D-178)
export const CONSISTENCY_KIND = ["conflict", "terms", "voice", "other_company"] as const;
const ConsistencyEditSchema = z.object({
  edits: z
    .array(
      z.object({
        /** The question label, as given in the input. */
        label: z.string().max(40),
        kind: z.enum(CONSISTENCY_KIND),
        /** One sentence for the TSI team: what is inconsistent and what the edit makes it agree with. */
        reason: z.string().max(300),
        /** Exact words from that answer, copied character for character, and what replaces them. */
        replacements: z.array(z.object({ find: z.string().min(1).max(600), replace: z.string().max(800) })).min(1).max(6),
      }),
    )
    .max(40),
});
export const ConsistencyEditOutput = taskOutput(ConsistencyEditSchema);

// AI-TASK-040 proposal_summary_writer (D-265)
const ProposalSummarySchema = z.object({
  /** One or two sentences that open the summary page: what TSI offers this buyer. */
  lead: z.string().max(600),
  /** The summary itself, in paragraphs separated by a blank line. */
  summary: z.string().max(12_000),
});
export const ProposalSummaryOutput = taskOutput(ProposalSummarySchema);

// AI-TASK-046 proposal_letter_writer (D-414)
const ProposalLetterSchema = z.object({
  /** The letter's body, between the greeting and the template's own closing words, in paragraphs separated by a blank line. */
  body: z.string().max(6_000),
});
export const ProposalLetterOutput = taskOutput(ProposalLetterSchema);

// AI-TASK-043 statement_splitter (D-338)
const StatementSplitSchema = z.object({
  statements: z
    .array(
      z.object({
        /** One short statement an expert can answer Yes or No to. */
        text: z.string().min(3).max(300),
        /** The draft's own words it came from, copied exactly. */
        source: z.string().min(3).max(600),
      }),
    )
    .max(6),
});
export const StatementSplitOutput = taskOutput(StatementSplitSchema);

// AI-TASK-042 expert_file_reader (D-337)
const ExpertFileReadSchema = z.object({
  questions: z
    .array(
      z.object({
        /** The question's id from the task input. */
        sme_question_id: z.string().min(1).max(80),
        /** True only when the file's words answer the question. */
        answered: z.boolean(),
        /** The answer in at most three plain sentences, from the file's words only; null when not answered. */
        answer: z.string().max(900).nullable(),
        /** The file's own words the answer rests on, each copied exactly from one passage. */
        quotes: z.array(z.object({ passage_id: z.string().min(1).max(80), text: z.string().min(3).max(600) })).max(4),
      }),
    )
    .max(40),
});
export const ExpertFileReadOutput = taskOutput(ExpertFileReadSchema);

// AI-TASK-041 proposal_asks_reader (D-269)
const ProposalAsksSchema = z.object({
  asks: z
    .array(
      z.object({
        /** Which part of the proposal the ask is for. */
        part: z.enum(["letter", "summary"]),
        /** content: what the words must say; commitment: what the bidder agrees to; style: how it reads or how long. */
        kind: z.enum(["content", "commitment", "style"]),
        /** The ask in a few plain words: "Understanding of the RFI's major objectives". */
        words: z.string().min(3).max(140),
        /** The RFP's own words that ask it, copied exactly from the source. */
        quote: z.string().min(3).max(600),
        /** The source_object_id of the passage the quote is from. */
        source: z.string().min(1).max(80),
      }),
    )
    .max(24),
});
export const ProposalAsksOutput = taskOutput(ProposalAsksSchema);

// AI-TASK-017 buyer_question_proposer (D-120)
const BUYER_QUESTION_BASIS = ["unclear_requirement", "conflicting_terms", "missing_information", "open_gate", "open_field"] as const;
const BuyerQuestionSuggestionSchema = z.object({
  suggestions: z
    .array(
      z.object({
        /** The question as TSI would submit it: neutral, one issue, citing the RFP section. */
        question: z.string().max(600),
        /** The requirement label or file spot id ("F3") it is about, as given, or null for the whole RFP. */
        about: z.string().max(40).nullable(),
        /** One sentence for the TSI team: what the answer changes. */
        why: z.string().max(240),
        basis: z.enum(BUYER_QUESTION_BASIS),
      }),
    )
    .max(10),
});
export const BuyerQuestionSuggestionOutput = taskOutput(BuyerQuestionSuggestionSchema);

// AI-TASK-045 unclear_spot_reader (D-397)
export const UNCLEAR_SPOT_BASIS = ["unclear", "conflicting", "missing_information"] as const;
const UnclearSpotSchema = z.object({
  spots: z
    .array(
      z.object({
        /** The ids of the passages it rests on, as given ("P12"); the app refuses any other. */
        passages: z.array(z.string().max(12)).min(1).max(6),
        basis: z.enum(UNCLEAR_SPOT_BASIS),
        /** One sentence for the bidder's team: what is unclear and what the answer changes. */
        note: z.string().max(240),
      }),
    )
    .max(8),
});
export const UnclearSpotOutput = taskOutput(UnclearSpotSchema);

// AI-TASK-029 compliance_placement (D-121)
const CompliancePlacementSchema = z.object({
  placements: z
    .array(
      z.object({
        /** The instruction's label, as given. */
        about: z.string().max(40),
        /** Where the response meets it: "Answer 3.04", "Signed cover letter", or null when nothing does. */
        where: z.string().max(140).nullable(),
        /** The words that meet it, from the answer, or null. */
        passage: z.string().max(280).nullable(),
      }),
    )
    .max(120),
});
export const CompliancePlacementOutput = taskOutput(CompliancePlacementSchema);

// AI-TASK-030 help_answerer (D-134)
const HelpAnswerSchema = z.object({
  /** The help topic the answer comes from, as given, or null when none covers the question. */
  topic_id: z.string().max(40).nullable(),
  /** Two sentences at most, in the app's words. */
  answer: z.string().max(400),
});
export const HelpAnswerOutput = taskOutput(HelpAnswerSchema);

// AI-TASK-032 addendum_answer_reader (D-130 follow-on)
const AddendumAnswersSchema = z.object({
  answers: z
    .array(
      z.object({
        /** The question as the addendum prints it. */
        question: z.string().max(1200),
        /** The buyer's answer as the addendum prints it. */
        answer: z.string().max(4000),
        /** The locator in brackets before the passage ("3", "Q&A row 12"), or null. */
        locator: z.string().max(80).nullable(),
        /** Words copied exactly from the answer, a sentence at most, so a person can find it. */
        quote: z.string().max(300),
        /** The id of the logged question it answers ("Q2"), or null when none is the same question. */
        answers_logged: z.string().max(12).nullable(),
        /** The RFP label the question is about ("4.03"), as the addendum names it, or null. */
        about: z.string().max(40).nullable(),
      }),
    )
    .max(80),
});
export const AddendumAnswersOutput = taskOutput(AddendumAnswersSchema);

// AI-TASK-033 required_forms_reader (D-150)
const RequiredFormsSortSchema = z.object({
  forms: z
    .array(
      z.object({
        /** The form's id as given ("F3"). */
        id: z.string().max(12),
        /** form = filled in or signed and submitted; document = supplied by the bidder; requirement = no file at all. */
        kind: z.enum(REQUIRED_FORM_KIND),
        timing: z.enum(REQUIRED_FORM_TIMING),
        /** Plain words when timing is only_if ("if bidding an alternate brand"), else null. */
        condition: z.string().max(160).nullable(),
        /** The id of an earlier form in the list that is the same document, else null. */
        same_as: z.string().max(12).nullable(),
      }),
    )
    .max(200),
});
export const RequiredFormsSortOutput = taskOutput(RequiredFormsSortSchema);

// AI-TASK-039 destination_reader (D-248)
const DestinationReadSchema = z.object({
  places: z
    .array(
      z.object({
        /** The instruction's id as given ("I3"). */
        instruction: z.string().max(12),
        /** The instruction's own words that say where the answers go, copied exactly. */
        quote: z.string().max(300),
        /** The headings and questions it names, by id ("R4"); a heading stands for the questions under it. */
        rows: z.array(z.string().max(12)).max(200),
        /** Where they go: our Word response, the buyer's spreadsheet, a form the buyer supplies, or the buyer's portal. */
        goes: z.enum(["word", "spreadsheet", "buyer_form", "portal"]),
      }),
    )
    .max(60),
});
export const DestinationReadOutput = taskOutput(DestinationReadSchema);

// AI-TASK-048 outline_reader
/**
 * What the RFP asks TSI to send, read across the whole package: each deliverable and, in each, the response
 * outline in output order. Passages and files by id only; an item's words are a short label (the buyer's
 * heading words, or a label such as "Tab E Minimum Qualifications").
 */
const OutlineReadSchema = z.object({
  deliverables: z
    .array(
      z.object({
        id: z.string().max(12),
        kind: z.enum(DELIVERABLE_KINDS),
        /** The buyer's name for it, in their words. */
        name: z.string().max(160),
        /** The package file it is, by id ("F2"), when the buyer supplied it; null when TSI makes it or it is not in the files. */
        file: z.string().max(12).nullable(),
        /** The passages that say to send it, by id ("P30"). */
        said_in: z.array(z.string().max(12)).max(20),
        /**
         * D-575: the format rule the RFP states for it, or null when it states none: the font in the
         * RFP's words, the smallest text size in points, the line spacing (1 single, 2 double), the
         * margin on every side in inches, whether the size holds for every word (headers and footers
         * too), whether the RFP leaves the rule open (more than one font or size, "or similar"), and
         * the passages that say so.
         */
        format: z
          .object({
            font: z.string().max(60).nullable(),
            min_size_pt: z.number().nullable(),
            line_spacing: z.number().nullable(),
            margins_in: z.number().nullable(),
            all_text: z.boolean(),
            unsure: z.boolean(),
            said_in: z.array(z.string().max(12)).max(10),
          })
          .nullable(),
        items: z
          .array(
            z.object({
              id: z.string().max(12),
              kind: z.enum(OUTLINE_ITEM_KINDS),
              words: z.string().max(160),
              /** True only where the RFP says to repeat the question or requirement words before the answer; false where it says not to, or says nothing. */
              print_words: z.boolean(),
              parent: z.string().max(12).nullable(),
              order: z.number().int(),
              /** For an answer or grid: the passages it must answer, by id. Empty for a section or fixed part. */
              covers: z.array(z.string().max(12)).max(400),
              fixed_type: z.enum(FIXED_PART_TYPES).nullable(),
            }),
          )
          .max(300),
      }),
    )
    .max(30),
});
export const OutlineReadOutput = taskOutput(OutlineReadSchema);

// AI-TASK-052 backtest_grader (D-512)
export const BacktestGradeSchema = z.object({
  result: z.enum(["usable", "small_edits", "rewrite", "nothing"]),
  reason: z.enum(["none", "missing", "old_content", "bid_specific"]),
  /** What the draft would need, at most 25 words; empty when usable. */
  missing: z.string().max(300),
});
export const BacktestGradeOutput = taskOutput(BacktestGradeSchema);
// AI-TASK-053 proposal_block_labeller (D-552)
/** What each block of a proposal TSI sent is, as runs of consecutive block ids. The app copies the words. */
export const PROPOSAL_BLOCK_LABEL = ["question", "heading", "answer", "group_heading", "legend", "cover", "contents", "signature", "form", "pointer", "buyer_instructions", "pricing", "other_out"] as const;
const ProposalBlockLabelSchema = z.object({
  runs: z.array(z.object({ from: z.number().int(), to: z.number().int(), label: z.enum(PROPOSAL_BLOCK_LABEL) })),
});
export const ProposalBlockLabelOutput = taskOutput(ProposalBlockLabelSchema);

// AI-TASK-055 sheet_mark_suggester (D-593)
/** The mark the answer supports, as the generic kind (D-451, D-562); the app maps it to the buyer's own words. Null: the answer does not say. */
const SheetMarkSuggestSchema = z.object({
  mark: z.enum(SHEET_MARK).nullable(),
  /** One sentence on why, for the person who decides. */
  reason: z.string().max(300),
  /** The answer's own words the mark rests on, copied exactly; empty when mark is null. */
  quote: z.string().max(300),
});
export const SheetMarkSuggestOutput = taskOutput(SheetMarkSuggestSchema);

// AI-TASK-047 best_guess_writer (D-423)
const BestGuessSchema = z.object({
  /** The parts of the question the current answer does not answer, in the question's words; all of them when there is no answer. */
  uncovered_parts: z.array(z.string().max(300)).max(12),
  /** One sentence when nothing is written: every part is covered, or the whole question is price, legal terms or a certification. */
  skipped: z.string().max(300).nullable(),
  gaps: z
    .array(
      z.object({
        /** The uncovered part it fills, as listed in uncovered_parts. */
        part: z.string().max(300),
        /** A short plain title for the part, no full stop. */
        heading: z.string().max(80),
        /** Framing, labels and blanks ("[[b1]]"); a sentence from a retrieved source carries its [id] after it. */
        text: z.string().max(2000),
        blanks: z
          .array(
            z.object({
              /** "b1", "b2": the marker in text without its brackets. */
              id: z.string().max(8),
              /** One short plain question an expert can answer. */
              question: z.string().max(120),
              /** A value a retrieved source states outright, with its id; null otherwise. Never preselected. */
              likely: z.object({ value: z.string().max(300), source_id: z.string() }).nullable(),
            }),
          )
          .max(12),
      }),
    )
    .max(12),
});
export const BestGuessOutput = taskOutput(BestGuessSchema);

export const TASK_OUTPUT_SCHEMAS = {
  "AI-TASK-001": IntakeClassificationOutput,
  "AI-TASK-002": PackageInventoryOutput,
  "AI-TASK-003": MetadataExtractionOutput,
  "AI-TASK-004": RequirementDecompositionOutput,
  "AI-TASK-005": GateAssessmentsOutput,
  "AI-TASK-006": TriageDecisionPackageOutput,
  "AI-TASK-007": SupportTierRecommendationOutput,
  "AI-TASK-008": ProjectPlanOutput,
  "AI-TASK-009": ResponseDraftOutput,
  "AI-TASK-011": SmeQuestionDraftOutput,
  "AI-TASK-012": LibraryItemSummaryOutput,
  "AI-TASK-013": QueryExpansionOutput,
  "AI-TASK-028": OutcomeNotesReadOutput,
  "AI-TASK-016": ResponseReadOutput,
  "AI-TASK-017": BuyerQuestionSuggestionOutput,
  "AI-TASK-029": CompliancePlacementOutput,
  "AI-TASK-030": HelpAnswerOutput,
  "AI-TASK-032": AddendumAnswersOutput,
  "AI-TASK-033": RequiredFormsSortOutput,
  "AI-TASK-034": ConsistencyEditOutput,
  "AI-TASK-036": RequirementClassificationOutput,
  "AI-TASK-037": QuestionCheckOutput,
  "AI-TASK-038": PictureReadOutput,
  "AI-TASK-039": DestinationReadOutput,
  "AI-TASK-040": ProposalSummaryOutput,
  "AI-TASK-041": ProposalAsksOutput,
  "AI-TASK-042": ExpertFileReadOutput,
  "AI-TASK-043": StatementSplitOutput,
  "AI-TASK-045": UnclearSpotOutput,
  "AI-TASK-046": ProposalLetterOutput,
  "AI-TASK-047": BestGuessOutput,
  "AI-TASK-048": OutlineReadOutput,
  "AI-TASK-052": BacktestGradeOutput,
  "AI-TASK-053": ProposalBlockLabelOutput,
  "AI-TASK-055": SheetMarkSuggestOutput,
} as const;
