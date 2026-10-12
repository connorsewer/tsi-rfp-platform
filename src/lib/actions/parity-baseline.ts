/**
 * The server actions from before WO-ask step 0a that have no definition yet ("not yet"). This list only
 * shrinks: convert an area to definitions and take its lines off; a new action is defined, never added
 * here (`parity.test.ts` fails on both). Sorted, keyed as `shell/action-scan.ts` keys them.
 *
 * The library's two link twins (createItemReviewLink, bulkSendForReview) took their own definitions
 * in slice B, `library_entry_review_link` and `library_review_packet_send`: their inputs differ from
 * `review_link_create` and `review_link_send_entries` (S2e-3), so neither is served unchanged.
 */
export const NOT_YET: readonly string[] = [
  // app/intake/actions.ts
  "app/intake/actions.ts addToRfp",
  "app/intake/actions.ts checkMailbox",
  "app/intake/actions.ts classify",
  "app/intake/actions.ts classifyWaiting",
  "app/intake/actions.ts convert",
  "app/intake/actions.ts createIntake",
  "app/intake/actions.ts review",
  "app/intake/actions.ts routeLinkAgain",
  // app/rfps/[rfp_id]/chain-actions.ts
  "app/rfps/[rfp_id]/chain-actions.ts dismissStepAction",
  "app/rfps/[rfp_id]/chain-actions.ts retryStepAction",
  // app/rfps/[rfp_id]/crm-actions.ts
  "app/rfps/[rfp_id]/crm-actions.ts createCrmRecordAction",
  // app/rfps/[rfp_id]/decision/actions.ts
  "app/rfps/[rfp_id]/decision/actions.ts reviseBidDecision",
  "app/rfps/[rfp_id]/decision/actions.ts runDecisionPackage",
  "app/rfps/[rfp_id]/decision/actions.ts runTierRecommendation",
  "app/rfps/[rfp_id]/decision/actions.ts submitBidDecision",
  "app/rfps/[rfp_id]/decision/actions.ts submitPreDecisionAuthorization",
  // app/rfps/[rfp_id]/extraction/actions.ts
  "app/rfps/[rfp_id]/extraction/actions.ts confirmExtractedField",
  // app/rfps/[rfp_id]/package/actions.ts
  "app/rfps/[rfp_id]/package/actions.ts attest",
  "app/rfps/[rfp_id]/package/actions.ts checkAddendumAction",
  "app/rfps/[rfp_id]/package/actions.ts confirmChecks",
  "app/rfps/[rfp_id]/package/actions.ts correctFile",
  "app/rfps/[rfp_id]/package/actions.ts handleMissingAction",
  "app/rfps/[rfp_id]/package/actions.ts inventory",
  "app/rfps/[rfp_id]/package/actions.ts reopenMissingAction",
  "app/rfps/[rfp_id]/package/actions.ts setMethodAction",
  // app/rfps/[rfp_id]/qa/actions.ts
  "app/rfps/[rfp_id]/qa/actions.ts askBuyerAction",
  "app/rfps/[rfp_id]/qa/actions.ts dropAddendumAnswerAction",
  "app/rfps/[rfp_id]/qa/actions.ts dropSuggestionAction",
  "app/rfps/[rfp_id]/qa/actions.ts editBuyerQuestionAction",
  "app/rfps/[rfp_id]/qa/actions.ts keepSuggestionAction",
  "app/rfps/[rfp_id]/qa/actions.ts markSentAction",
  "app/rfps/[rfp_id]/qa/actions.ts recordAddendumAnswerAction",
  "app/rfps/[rfp_id]/qa/actions.ts recordAnswerAction",
  "app/rfps/[rfp_id]/qa/actions.ts suggestAction",
  "app/rfps/[rfp_id]/qa/actions.ts withdrawAction",
  // app/rfps/[rfp_id]/review/actions.ts
  "app/rfps/[rfp_id]/review/actions.ts approveAnswer",
  "app/rfps/[rfp_id]/review/actions.ts approveQuestionDispatch",
  "app/rfps/[rfp_id]/review/actions.ts changeQuestionDue",
  "app/rfps/[rfp_id]/review/actions.ts draftQuestion",
  "app/rfps/[rfp_id]/review/actions.ts recordQuestionAnswer",
  "app/rfps/[rfp_id]/review/actions.ts restoreAnswer",
  "app/rfps/[rfp_id]/review/actions.ts saveEdit",
  "app/rfps/[rfp_id]/review/actions.ts sendAnswerBack",
  "app/rfps/[rfp_id]/review/actions.ts writeAnswer",
  // app/rfps/[rfp_id]/submission/actions.ts
  "app/rfps/[rfp_id]/submission/actions.ts confirmInstructionAction",
  "app/rfps/[rfp_id]/submission/actions.ts readResponseAgain",
  "app/rfps/[rfp_id]/submission/actions.ts submitMismatchResolution",
  "app/rfps/[rfp_id]/submission/actions.ts submitNoArtifacts",
  "app/rfps/[rfp_id]/submission/actions.ts submitOutcome",
  "app/rfps/[rfp_id]/submission/actions.ts submitSignOffFinalQa",
  "app/rfps/[rfp_id]/submission/actions.ts submitStartFinalQa",
  "app/rfps/[rfp_id]/submission/actions.ts suggestPlacementsAction",
  // app/rfps/[rfp_id]/submission/debrief/actions.ts
  "app/rfps/[rfp_id]/submission/debrief/actions.ts editDebriefAction",
  "app/rfps/[rfp_id]/submission/debrief/actions.ts readNotesAction",
  "app/rfps/[rfp_id]/submission/debrief/actions.ts submitAnswerMark",
  "app/rfps/[rfp_id]/submission/debrief/actions.ts submitDebrief",
  // app/settings/crm/actions.ts
  "app/settings/crm/actions.ts runCrmSync",
  // app/settings/people/actions.ts
  "app/settings/people/actions.ts addPersonFromPicker",
  "app/settings/people/actions.ts createSubjectArea",
  "app/settings/people/actions.ts removeArea",
  "app/settings/people/actions.ts renameArea",
  "app/settings/people/actions.ts setAreaCover",
  // app/settings/system/portals/actions.ts
  "app/settings/system/portals/actions.ts runPortalWatch",
  // app/today/directory-actions.ts
  "app/today/directory-actions.ts moveLeaverWork",
  "app/today/directory-actions.ts nameDirectoryPerson",
  "app/today/directory-actions.ts setPersonAway",
  // app/today/recheck-actions.ts
  "app/today/recheck-actions.ts makeRecheckPacket",
  // app/work/actions.ts
  "app/work/actions.ts assignOwner",
  "app/work/actions.ts createRfp",
  "app/work/actions.ts decideCrmMatchAction",
  "app/work/actions.ts saveRfpDetails",
  "app/work/actions.ts setRfpClosed",
  "app/work/actions.ts settlePastDeadlineAction",
];
