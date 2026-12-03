import { intakeClassifierTask } from "./intake-classifier";
import { packageInventoryAnalyzerTask } from "./package-inventory-analyzer";
import { metadataExtractorTask } from "./metadata-extractor";
import { requirementDecomposerTask } from "./requirement-decomposer";
import { gateAssessorTask } from "./gate-assessor";
import { triageDecisionPackageGeneratorTask } from "./triage-decision-package-generator";
import { supportTierRecommenderTask } from "./support-tier-recommender";
import { kickoffAndProjectPlanGeneratorTask } from "./kickoff-and-project-plan-generator";
import { contentRetrievalAndResponseDraftTask } from "./content-retrieval-and-response-draft";
import { smeQuestionDrafterTask } from "./sme-question-drafter";
import { libraryItemSummarizerTask } from "./library-item-summarizer";
import { queryExpanderTask } from "./query-expander";
import { outcomeNotesReaderTask } from "./outcome-notes-reader";
import { responseConsistencyReaderTask } from "./response-consistency-reader";
import { buyerQuestionProposerTask } from "./buyer-question-proposer";
import { compliancePlacementTask } from "./compliance-placement";
import { helpAnswererTask } from "./help-answerer";
import { addendumAnswerReaderTask } from "./addendum-answer-reader";
import { requiredFormsReaderTask } from "./required-forms-reader";
import { destinationReaderTask } from "./destination-reader";
import { draftingConsistencyEditorTask } from "./drafting-consistency-editor";
import { requirementClassifierTask } from "./requirement-classifier";
import { questionCheckerTask } from "./question-checker";
import { pictureReaderTask } from "./picture-reader";
import { proposalSummaryWriterTask } from "./proposal-summary-writer";
import { proposalLetterWriterTask } from "./proposal-letter-writer";
import { bestGuessWriterTask } from "./best-guess-writer";
import { outlineReaderTask } from "./outline-reader";
import { backtestGraderTask } from "./backtest-grader";
import { proposalAsksReaderTask } from "./proposal-asks-reader";
import { expertFileReaderTask } from "./expert-file-reader";
import { statementSplitterTask } from "./statement-splitter";
import { unclearSpotReaderTask } from "./unclear-spot-reader";
import { proposalBlockLabellerTask } from "./proposal-block-labeller";
import { sheetMarkSuggesterTask } from "./sheet-mark-suggester";

export {
  proposalBlockLabellerTask,
  pictureReaderTask,
  requirementClassifierTask,
  questionCheckerTask,
  intakeClassifierTask,
  packageInventoryAnalyzerTask,
  metadataExtractorTask,
  requirementDecomposerTask,
  gateAssessorTask,
  triageDecisionPackageGeneratorTask,
  supportTierRecommenderTask,
  kickoffAndProjectPlanGeneratorTask,
  contentRetrievalAndResponseDraftTask,
  smeQuestionDrafterTask,
  libraryItemSummarizerTask,
  queryExpanderTask,
  outcomeNotesReaderTask,
  responseConsistencyReaderTask,
  buyerQuestionProposerTask,
  compliancePlacementTask,
  helpAnswererTask,
  addendumAnswerReaderTask,
  requiredFormsReaderTask,
  destinationReaderTask,
  draftingConsistencyEditorTask,
  proposalSummaryWriterTask,
  proposalLetterWriterTask,
  bestGuessWriterTask,
  outlineReaderTask,
  proposalAsksReaderTask,
};

export type {
  IntakeClassifierInput,
  IntakeClassificationOutputT,
} from "./intake-classifier";
export type { PackageInventoryInput, PackageInventoryOutputT } from "./package-inventory-analyzer";
export type { MetadataExtractorInput, MetadataExtractionOutputT } from "./metadata-extractor";
export type { RequirementDecomposerInput, RequirementDecompositionOutputT } from "./requirement-decomposer";
export type { GateAssessorInput, GateAssessmentsOutputT } from "./gate-assessor";
export type { TriageDecisionPackageInput, TriageDecisionPackageOutputT } from "./triage-decision-package-generator";
export type { SupportTierRecommenderInput, SupportTierRecommendationOutputT } from "./support-tier-recommender";
export type { KickoffAndProjectPlanInput, ProjectPlanOutputT } from "./kickoff-and-project-plan-generator";
export type { ContentRetrievalAndResponseDraftInput, ResponseDraftOutputT } from "./content-retrieval-and-response-draft";
export type { SmeQuestionDrafterInput, SmeQuestionDraftOutputT } from "./sme-question-drafter";
export type { LibraryItemSummarizerInput, LibraryItemSummaryOutputT } from "./library-item-summarizer";
export type { QueryExpanderInput, QueryExpansionOutputT } from "./query-expander";
export type { OutcomeNotesReaderInput, OutcomeNotesReadOutputT } from "./outcome-notes-reader";
export type { ResponseConsistencyReaderInput, ResponseReadOutputT } from "./response-consistency-reader";
export type { BuyerQuestionProposerInput, BuyerQuestionSuggestionOutputT } from "./buyer-question-proposer";
export type { CompliancePlacementInput, CompliancePlacementOutputT } from "./compliance-placement";

/** Every task, keyed by id — matches `TASK_OUTPUT_SCHEMAS` in ../task-schemas.ts. */
export const TASKS = {
  "AI-TASK-001": intakeClassifierTask,
  "AI-TASK-002": packageInventoryAnalyzerTask,
  "AI-TASK-003": metadataExtractorTask,
  "AI-TASK-004": requirementDecomposerTask,
  "AI-TASK-005": gateAssessorTask,
  "AI-TASK-006": triageDecisionPackageGeneratorTask,
  "AI-TASK-007": supportTierRecommenderTask,
  "AI-TASK-008": kickoffAndProjectPlanGeneratorTask,
  "AI-TASK-009": contentRetrievalAndResponseDraftTask,
  "AI-TASK-011": smeQuestionDrafterTask,
  "AI-TASK-012": libraryItemSummarizerTask,
  "AI-TASK-013": queryExpanderTask,
  "AI-TASK-028": outcomeNotesReaderTask,
  "AI-TASK-016": responseConsistencyReaderTask,
  "AI-TASK-017": buyerQuestionProposerTask,
  "AI-TASK-029": compliancePlacementTask,
  "AI-TASK-030": helpAnswererTask,
  "AI-TASK-032": addendumAnswerReaderTask,
  "AI-TASK-033": requiredFormsReaderTask,
  "AI-TASK-034": draftingConsistencyEditorTask,
  "AI-TASK-036": requirementClassifierTask,
  "AI-TASK-037": questionCheckerTask,
  "AI-TASK-039": destinationReaderTask,
  "AI-TASK-040": proposalSummaryWriterTask,
  "AI-TASK-041": proposalAsksReaderTask,
  "AI-TASK-042": expertFileReaderTask,
  "AI-TASK-043": statementSplitterTask,
  "AI-TASK-045": unclearSpotReaderTask,
  "AI-TASK-046": proposalLetterWriterTask,
  "AI-TASK-047": bestGuessWriterTask,
  "AI-TASK-048": outlineReaderTask,
  "AI-TASK-052": backtestGraderTask,
  "AI-TASK-053": proposalBlockLabellerTask,
  "AI-TASK-055": sheetMarkSuggesterTask,
} as const;
