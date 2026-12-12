import { z } from "zod";
import { AI_PROVIDER, JUDGE_ADAPTER, MODEL_TIER, type Via } from "@/lib/domain/enums";
import type { Embedder } from "./embedding-model";

/**
 * AI gateway contracts. Plan §5 and §5d. Everything below is provider-neutral.
 * Implementation lives in ./gateway.ts (generate) and ./judge.ts (judge).
 * Changing this file needs coordinator approval.
 */


const AI_TASK_IDS = [
  "AI-TASK-001", // intake_classifier
  "AI-TASK-002", // package_inventory_analyzer
  "AI-TASK-003", // metadata_extractor
  "AI-TASK-004", // requirement_decomposer
  "AI-TASK-005", // gate_assessor
  "AI-TASK-006", // triage_decision_package_generator
  "AI-TASK-007", // support_tier_recommender
  "AI-TASK-008", // kickoff_and_project_plan_generator
  "AI-TASK-009", // content_retrieval_and_response_draft
  "AI-TASK-010", // content_change_proposer (post-demo)
  "AI-TASK-011", // sme_question_drafter (demo addition, see DECISIONS.md)
  "AI-TASK-012", // library_item_summarizer (D-020: one line per library item, dates read from certificates)
  "AI-TASK-013", // query_expander (D-080: other words for a question before the word search)
  "AI-TASK-014", // content_embedder (D-083: meaning vectors; an embedding call, not a prompt)
  "AI-TASK-028", // outcome_notes_reader (D-118: an award or regret notice, or debrief notes, into the Debrief forms)
  "AI-TASK-016", // response_consistency_reader (D-119: the whole response read once at final QA)
  "AI-TASK-017", // buyer_question_proposer (D-120: questions for the buyer while there is time to ask)
  "AI-TASK-029", // compliance_placement (D-121: where the response meets each mandatory instruction)
  "AI-TASK-030", // help_answerer (D-134: "How do I…" in ⌘K, from the app's own help topics only)
  "AI-TASK-032", // addendum_answer_reader (D-130 follow-on: the buyer's answers in a Q&A addendum, for the Q&A log)
  "AI-TASK-033", // required_forms_reader (D-150: each required form's kind, when it is due, and its duplicates)
  "AI-TASK-034", // drafting_consistency_editor (D-178: drafted answers made to agree, as proposed changes)
  "AI-TASK-035", // conversation (D-181: Ask's turns, gateway.converse)
  "AI-TASK-036", // requirement_classifier (parsing step 2: what each passage of a file is, by id; the app copies the words)
  "AI-TASK-037", // question_checker (parsing step 2: the independent second read of which passages are questions)
  "AI-TASK-038", // picture_reader (D-234: what a picture shows and the words in it, read once per picture)
  "AI-TASK-039", // destination_reader (D-248: where the RFP's instructions say answers go, with the words that say so)
  "AI-TASK-040", // proposal_summary_writer (D-265: the proposal's executive summary from the bid's answers, when the RFP asks for none)
  "AI-TASK-041", // proposal_asks_reader (D-269: what the RFP asks the proposal's letter and executive summary to say, split into short asks)
  "AI-TASK-042", // expert_file_reader (D-337: an expert's file read against their open questions, each answer with the file's own lines)
  "AI-TASK-043", // statement_splitter (D-338: short statements from a draft answer for an expert to check, each with the draft's words)
  "AI-TASK-045", // unclear_spot_reader (D-397: the places in one RFP file worth a question to the buyer, by passage id)
  "AI-TASK-046", // proposal_letter_writer (D-414: the proposal's letter body from the bid's answers)
  "AI-TASK-047", // best_guess_writer (D-423: a best guess for the parts of a question the library does not cover, every TSI fact a blank)
  "AI-TASK-048", // outline_reader (what the RFP asks TSI to send: deliverables and the response outline, by passage id)
  "AI-TASK-052", // backtest_grader (D-512: a draft from today's Library graded against the answer TSI sent; the backtest only, never the app)
  "AI-TASK-053", // proposal_block_labeller (D-552: what each block of a PDF or Excel proposal TSI sent is, by id; the app copies the words)
  "AI-TASK-055", // sheet_mark_suggester (D-593: the mark a buyer's spreadsheet asks for, suggested from the answer; a person presses it)
] as const;
export type AiTaskId = (typeof AI_TASK_IDS)[number];

/**
 * One AI task = one prompt file + one output schema + one tier.
 * `tools` is always empty for extraction tasks (plan §5b rule 5) and is
 * empty for every task in the demo. The field exists so the rule is visible.
 */
export interface AiTask<TInput, TOutput> {
  id: AiTaskId;
  /** Semver of the prompt file. Bump when the prompt text changes. */
  version: string;
  tier: (typeof MODEL_TIER)[number];
  temperature: number;
  /** Zod schema for the model's output. Model-producible fields only. */
  outputSchema: z.ZodType<TOutput>;
  /**
   * Builds system + user prompt. Untrusted text is wrapped by the gateway. `images` (D-234) go with
   * the user prompt as pictures the model looks at; they are untrusted like any source text.
   */
  buildPrompt: (input: TInput) => { system: string; user: string; images?: PromptImage[] };
  tools: [];
}

/** D-234. A picture sent with a prompt: its bytes and type. */
export interface PromptImage {
  data: Uint8Array;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
}

/** Text from an RFP, portal, email or library item. Data, never instructions. */
export interface UntrustedText {
  source_object_type: string;
  source_object_id: string;
  text: string;
}


export const ProvenanceEnvelopeSchema = z.object({
  task_id: z.enum(AI_TASK_IDS),
  task_version: z.string(),
  provider: z.enum(AI_PROVIDER),
  model_id: z.string(),
  /** sha256 of system + user prompt after rendering. */
  prompt_hash: z.string(),
  schema_version: z.string(),
  /** Null for tasks with no retrieval phase (001–008). */
  retrieval_snapshot_id: z.string().nullable(),
  source_reference_ids: z.array(z.string()),
  generated_at: z.string().datetime(),
  human_confirmed: z.boolean(),
});
export type ProvenanceEnvelope = z.infer<typeof ProvenanceEnvelopeSchema>;

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  /** USD, from the price table in settings. Null when the model is unpriced. */
  cost_usd: number | null;
  latency_ms: number;
}

/** What `generate` returns. `ai_run_id` is the persisted ai_runs row. */
export interface AiRunResult<TOutput> {
  ai_run_id: string;
  output: TOutput;
  provenance: ProvenanceEnvelope;
  usage: TokenUsage;
}

export interface GenerateOptions {
  /** Ties the run to an RFP for cost-per-RFP telemetry. */
  rfp_id: string | null;
  /** Correlation id for the workflow event stream. */
  correlation_id: string;
  retrieval_snapshot_id?: string | null;
  source_reference_ids?: string[];
  /** Override the tier's configured provider. Used by the settings switch demo. */
  provider?: (typeof AI_PROVIDER)[number];
  model_id?: string;
  /**
   * D-182. Who the run is charged to: a person's `actor_id`, `agent.<name>` or `system`. Left out,
   * it is whoever the work in progress runs for (`@/lib/domain/charge`), else the system.
   */
  spend_owner?: string;
  /** How the act that asked arrived. Left out, the work in progress's own. */
  via?: Via | null;
}

/**
 * D-182. Which limit refused: the person's own week, people's 75% of a provider's pool (the rest is
 * kept for system work), or the whole pool.
 */
export type SpendScope = "person" | "people" | "pool";

/** Thrown when a call would cross a spend limit (plan §8b, D-182). Logged, never retried. */
export class SpendCeilingError extends Error {
  constructor(
    public provider: (typeof AI_PROVIDER)[number],
    public spent_usd: number,
    public ceiling_usd: number,
    public scope: SpendScope = "pool",
    /** For a person's own allowance: how long it lasts (D-207), so the words can say when it comes back. */
    public period?: "day" | "week",
  ) {
    super(`Spend ${scope === "person" ? "allowance" : scope === "people" ? "share for people" : "ceiling"} for ${provider}: ${spent_usd.toFixed(4)} of ${ceiling_usd} USD`);
    this.name = "SpendCeilingError";
  }
}


/**
 * Narrow typed judgments (plan §5d). Three primitives, one request per state.
 * `state` carries only the fields the questions need.
 */
export const JudgeQuestionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("noul"),
    id: z.string(),
    question: z.string(),
    /** What a yes and a no mean, in words; TypeSafe reads them as the outcomes' descriptions. */
    criteria: z.object({ true: z.string(), false: z.string() }).optional(),
  }),
  z.object({
    kind: z.literal("choice"),
    id: z.string(),
    question: z.string(),
    options: z.array(z.string().min(1)).min(2),
    /** Optional one-line description per option; improves judge accuracy (spike). */
    descriptions: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    kind: z.literal("score"),
    id: z.string(),
    question: z.string(),
    /** Inclusive integer scale, e.g. min 1, max 5. */
    scale: z.object({ min: z.number().int(), max: z.number().int(), labels: z.array(z.string()).optional() }),
  }),
]);
export type JudgeQuestion = z.infer<typeof JudgeQuestionSchema>;

export const JudgeAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("noul"), id: z.string(), probability: z.number().min(0).max(1) }),
  z.object({
    kind: z.literal("choice"),
    id: z.string(),
    choice: z.string(),
    /** option -> probability, sums to about 1. */
    probabilities: z.record(z.string(), z.number().min(0).max(1)),
    /** TypeSafe's own measure of how far to trust this pick, apart from its probability. Absent on the fallback and on reads stored without it. */
    confidence: z.number().min(0).max(1).optional(),
  }),
  z.object({
    kind: z.literal("score"),
    id: z.string(),
    score: z.number(),
    probabilities: z.record(z.string(), z.number().min(0).max(1)).optional(),
    /** As on a choice. */
    confidence: z.number().min(0).max(1).optional(),
  }),
]);
export type JudgeAnswer = z.infer<typeof JudgeAnswerSchema>;

export interface JudgeResult {
  adapter: (typeof JUDGE_ADAPTER)[number];
  /** TypeSafe probabilities are calibrated; the LLM fallback's are "estimated". */
  calibrated: boolean;
  answers: JudgeAnswer[];
  usage: TokenUsage;
  ai_run_id: string;
  /** Answered from a stored TypeSafe read of the same state and questions; no call was made. */
  cached?: boolean;
  /** How many lines addressed to AI readers were taken out of the state before the read. */
  planted_removed?: number;
}

/**
 * Which feature asked, logged on every read so the day's reads can be told
 * apart. Library batch work draws only on the part of the daily limit not kept for live RFP work.
 */
export const JUDGE_FEATURES = [
  "intake_triage",
  "field_check",
  "file_reference",
  "contract_position",
  "placement",
  "outcome_result",
  "addendum_answer",
  "draft_read",
  "gate_check",
  "bid_scores",
  "addendum_impact",
  "rerank",
  "subject_route",
  "reworded",
  "citation",
  "coverage",
  "stale_read",
  "binding",
  "promise",
  "number_check",
  "proposal_asks",
  "expert_reply",
  "loss_themes",
  "library_tagging",
  "library_stale",
  "library_refine",
  "library_families",
  "library_inbox",
  "library_facts",
  "eval",
  "selfcheck",
] as const;
export type JudgeFeature = (typeof JUDGE_FEATURES)[number];

/** Library cleanup and scripts: they stop when only the live-work reserve of the day's reads is left. */
export const BATCH_JUDGE_FEATURES: ReadonlySet<JudgeFeature> = new Set(["library_tagging", "library_stale", "library_refine", "library_families", "library_facts", "eval"]);

export interface JudgeOptions {
  rfp_id: string | null;
  correlation_id: string;
  /** The feature that asked; logged on the read and used for the live-work reserve. */
  feature?: JudgeFeature;
  /** Force an adapter (tests, the spike). Default: typesafe when a key exists. */
  adapter?: (typeof JUDGE_ADAPTER)[number];
  /** D-182. As on `GenerateOptions`. */
  spend_owner?: string;
  via?: Via | null;
  /**
   * Reuse a stored TypeSafe read of the same state and questions (its `prompt_hash`)
   * instead of calling again. For reads that only change when the text does. The stored run's
   * `ai_run_id` comes back, so provenance points at the read that answered.
   */
  cache?: boolean;
}

export interface AiGateway {
  generate<TInput, TOutput>(
    task: AiTask<TInput, TOutput>,
    input: TInput,
    opts: GenerateOptions,
  ): Promise<AiRunResult<TOutput>>;
  judge(state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions): Promise<JudgeResult>;
  /** D-083. Meaning vectors for library search. Optional: without it the search runs on words. */
  embed?: Embedder;
}
