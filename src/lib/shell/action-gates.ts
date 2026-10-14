import type { GateSet } from "./action-scan";

/**
 * Every server action and the gate it reaches, kept by hand so a change of gate is a change in
 * this file that review sees (foundation pass, review decision 3). `action-gates.test.ts` holds
 * the tree to it: an action the scan finds with other gates, or missing here, fails. An open
 * action (`[]`) needs its reason in `OPEN` below; `reader` is anyone with access, viewers included,
 * so a read that returns record text or spends on a model still asks who is reading. An
 * action that serves a definition (`serverAction("name", …)`, WO-ask) reaches the gate its definition's `who` names; its class
 * and undo kind are in the definition, and Ask's parity guard (`lib/actions/parity.test.ts`) reads them there.
 *
 * `acting` throws for a viewer; `writer`, `superAdmin`, `operator` and `reader` return a `Refusal` (`lib/shell/me`).
 * `operator` is a super admin on OPERATOR_EMAILS, or any super admin while it is unset.
 */
export const ACTION_GATES: Record<string, GateSet> = {
  // app/admin-actions.ts
  "app/admin-actions.ts unlockAdmin": [],
  // app/content/[id]/actions.ts
  "app/content/[id]/actions.ts acceptSuggestionsAction": ["writer"],
  "app/content/[id]/actions.ts assignOwner": ["writer"],
  "app/content/[id]/actions.ts createItemReviewLink": ["writer"],
  "app/content/[id]/actions.ts findEntries": ["reader"],
  "app/content/[id]/actions.ts keepSeparateEntry": ["writer"],
  "app/content/[id]/actions.ts recordTrustDecision": ["writer"],
  "app/content/[id]/actions.ts replaceWith": ["writer"],
  "app/content/[id]/actions.ts resolvePairAction": ["writer"],
  "app/content/[id]/actions.ts saveAndApprove": ["writer"],
  "app/content/[id]/actions.ts saveContentEdit": ["writer"],
  "app/content/[id]/actions.ts setEntryRecheckAction": ["writer"],
  "app/content/[id]/actions.ts setEntryTagsAction": ["writer"],
  "app/content/[id]/actions.ts setEntryTypeAction": ["writer"],
  "app/content/[id]/actions.ts setRestrictedAction": ["writer"],
  // app/content/actions.ts
  "app/content/actions.ts acceptSuggestedOwners": ["writer"],
  "app/content/actions.ts addDocument": ["writer"],
  "app/content/actions.ts compareEdits": ["writer"],
  "app/content/actions.ts createEntry": ["writer"],
  "app/content/actions.ts decideFactEditsAction": ["writer"],
  "app/content/actions.ts decideInboxCandidate": ["writer"],
  "app/content/actions.ts decideLibraryChange": ["writer"],
  "app/content/actions.ts decideRepeatedEdit": ["writer"],
  "app/content/actions.ts readInboxWithJev": ["writer"],
  "app/content/actions.ts runLibraryCleanup": ["writer"],
  "app/content/actions.ts suggestedEntriesFor": ["reader"],
  "app/content/actions.ts uploadLibraryCopy": ["acting"],
  // app/content/bulk-actions.ts
  "app/content/bulk-actions.ts bulkDecision": ["writer"],
  "app/content/bulk-actions.ts bulkOwner": ["writer"],
  "app/content/bulk-actions.ts bulkReviewDate": ["writer"],
  "app/content/bulk-actions.ts bulkSendForReview": ["writer"],
  "app/content/bulk-actions.ts bulkTags": ["writer"],
  "app/content/bulk-actions.ts replaceApply": ["writer"],
  "app/content/bulk-actions.ts replacePreview": ["reader"],
  "app/content/bulk-actions.ts undoBulk": ["writer"],
  // app/content/review/actions.ts
  "app/content/review/actions.ts recordReview": ["writer"],
  // app/content/search/actions.ts
  "app/content/search/actions.ts composeLibraryAnswer": ["reader"],
  // app/intake/actions.ts
  "app/intake/actions.ts addRoutePerson": ["operator", "superAdmin"],
  "app/intake/actions.ts addToRfp": ["writer"],
  "app/intake/actions.ts checkMailbox": ["writer"],
  "app/intake/actions.ts classify": ["writer"],
  "app/intake/actions.ts classifyWaiting": ["writer"],
  "app/intake/actions.ts convert": ["writer"],
  "app/intake/actions.ts createIntake": ["writer"],
  "app/intake/actions.ts importEmailFiles": ["acting"],
  "app/intake/actions.ts review": ["writer"],
  "app/intake/actions.ts routeLinkAgain": ["writer"],
  // app/onboarding-actions.ts
  "app/onboarding-actions.ts answerHowAction": [],
  "app/onboarding-actions.ts forgetTourAction": [],
  "app/onboarding-actions.ts hideChecklistAction": [],
  "app/onboarding-actions.ts hintSeenAction": [],
  "app/onboarding-actions.ts hintsOffAction": [],
  "app/onboarding-actions.ts practiceProgressAction": [],
  "app/onboarding-actions.ts resetOnboardingAction": [],
  "app/onboarding-actions.ts startPracticeAction": ["acting"],
  "app/onboarding-actions.ts tourEndedAction": [],
  "app/onboarding-actions.ts tourSeenAction": [],
  "app/onboarding-actions.ts welcomeShownAction": [],
  "app/onboarding-actions.ts welcomedAction": [],
  // app/policy/actions.ts
  "app/policy/actions.ts approvePolicyAction": ["superAdmin"],
  "app/policy/actions.ts changePolicyAction": ["superAdmin"],
  "app/policy/actions.ts resetPolicyAction": ["superAdmin"],
  // app/r/[token]/actions.ts
  "app/r/[token]/actions.ts recordExpertAnswerAction": [],
  "app/r/[token]/actions.ts recordReviewAction": [],
  "app/r/[token]/actions.ts recordRouteAnswerAction": [],
  // app/rfps/[rfp_id]/chain-actions.ts
  "app/rfps/[rfp_id]/chain-actions.ts dismissStepAction": ["writer"],
  "app/rfps/[rfp_id]/chain-actions.ts retryStepAction": ["writer"],
  // app/rfps/[rfp_id]/crm-actions.ts
  "app/rfps/[rfp_id]/crm-actions.ts createCrmRecordAction": ["writer"],
  "app/rfps/[rfp_id]/crm-actions.ts crmAccountContactsAction": ["writer"],
  "app/rfps/[rfp_id]/crm-actions.ts previewCrmCreateAction": ["writer"],
  // app/rfps/[rfp_id]/decision/actions.ts
  "app/rfps/[rfp_id]/decision/actions.ts reviseBidDecision": ["superAdmin"],
  "app/rfps/[rfp_id]/decision/actions.ts runDecisionPackage": ["writer"],
  "app/rfps/[rfp_id]/decision/actions.ts addPackageNote": ["writer"],
  "app/rfps/[rfp_id]/decision/actions.ts runTierRecommendation": ["writer"],
  "app/rfps/[rfp_id]/decision/actions.ts submitBidDecision": ["writer"],
  "app/rfps/[rfp_id]/decision/actions.ts submitPreDecisionAuthorization": ["writer"],
  // app/rfps/[rfp_id]/decision/summary/actions.ts
  "app/rfps/[rfp_id]/decision/summary/actions.ts makeGoNoGoAct": ["writer"],
  "app/rfps/[rfp_id]/decision/summary/actions.ts shareGoNoGoAct": ["writer"],
  "app/rfps/[rfp_id]/decision/summary/actions.ts unshareGoNoGoAct": ["writer"],
  "app/rfps/[rfp_id]/decision/summary/actions.ts noteGoNoGoAct": ["writer"],
  // app/rfps/[rfp_id]/drafting/document/actions.ts
  "app/rfps/[rfp_id]/drafting/document/actions.ts markSectionReadyAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/document/actions.ts reopenSectionAction": ["writer"],
  // app/rfps/[rfp_id]/drafting/actions.ts
  "app/rfps/[rfp_id]/drafting/actions.ts applyDraftingNotesAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts approveCleanAnswersAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts checkConsistencyAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts copySameAnswerAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts decideRfpChange": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts placeChangeAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts placeFactAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts draftOneAnswer": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts draftRemainingAnswers": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts reviseAnswer": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts saveDraftingNotes": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts startFromLastTimeAction": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts stopDraftingRun": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts undoRevision": ["writer"],
  "app/rfps/[rfp_id]/drafting/actions.ts unlinkSameQuestionAction": ["writer"],
  // app/rfps/[rfp_id]/drafting/governance-actions.ts
  "app/rfps/[rfp_id]/drafting/governance-actions.ts runGovernanceChecks": ["writer"],
  // app/rfps/[rfp_id]/drafting/library/actions.ts
  "app/rfps/[rfp_id]/drafting/library/actions.ts sendForReview": ["writer"],
  "app/rfps/[rfp_id]/drafting/library/actions.ts sendToOwners": ["writer"],
  // app/rfps/[rfp_id]/drafting/owner-actions.ts
  "app/rfps/[rfp_id]/drafting/owner-actions.ts assignOwnerGroup": ["writer"],
  "app/rfps/[rfp_id]/drafting/owner-actions.ts assignQuestionOwner": ["writer"],
  "app/rfps/[rfp_id]/drafting/owner-actions.ts fillOwnersFromDomains": ["writer"],
  "app/rfps/[rfp_id]/drafting/owner-actions.ts undoOwnerGroup": ["writer"],
  // app/rfps/[rfp_id]/drafting/proposal/actions.ts
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts saveProposalAct": ["writer"],
  // app/rfps/[rfp_id]/drafting/registry/actions.ts
  "app/rfps/[rfp_id]/drafting/registry/actions.ts decideFactRequestAct": ["writer"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts removeFactValueAct": ["writer"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts adoptProposalAct": ["superAdmin"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts changeFactValueAct": ["superAdmin"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts confirmFactAct": ["superAdmin"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts dismissProposalAct": ["superAdmin"],
  "app/rfps/[rfp_id]/drafting/registry/actions.ts setFactOwnerAct": ["superAdmin"],
  // app/rfps/[rfp_id]/drafting/review-link-actions.ts
  "app/rfps/[rfp_id]/drafting/review-link-actions.ts createReviewLink": ["writer"],
  "app/rfps/[rfp_id]/drafting/review-link-actions.ts withdrawReviewLink": ["writer"],
  // app/rfps/[rfp_id]/export/actions.ts
  "app/rfps/[rfp_id]/export/actions.ts uploadEditedCopy": ["acting"],
  // app/rfps/[rfp_id]/extraction/actions.ts
  "app/rfps/[rfp_id]/extraction/actions.ts confirmExtractedField": ["writer"],
  // app/rfps/[rfp_id]/package/actions.ts
  "app/rfps/[rfp_id]/package/actions.ts addFiles": ["acting"],
  "app/rfps/[rfp_id]/package/actions.ts attest": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts checkAddendumAction": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts confirmChecks": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts correctFile": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts handleMissingAction": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts inventory": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts readFileAction": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts reopenMissingAction": ["writer"],
  "app/rfps/[rfp_id]/package/actions.ts setMethodAction": ["writer"],
  // app/rfps/[rfp_id]/plan/actions.ts
  "app/rfps/[rfp_id]/plan/actions.ts moveFormAction": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts runPlanGeneration": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts sortFormsAction": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitKickoffAnswers": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitKickoffQuestions": ["superAdmin"],
  "app/rfps/[rfp_id]/plan/actions.ts submitMilestoneEdit": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitMilestoneStatus": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitNewTask": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitTaskEdit": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitTaskOwner": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitTaskRemoval": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitTaskStatus": ["writer"],
  "app/rfps/[rfp_id]/plan/actions.ts submitTierAndPlan": ["writer"],
  // app/rfps/[rfp_id]/qa/actions.ts
  "app/rfps/[rfp_id]/qa/actions.ts askBuyerAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts dropAddendumAnswerAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts dropSuggestionAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts editBuyerQuestionAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts keepSuggestionAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts markSentAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts recordAddendumAnswerAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts recordAnswerAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts suggestAction": ["writer"],
  "app/rfps/[rfp_id]/qa/actions.ts withdrawAction": ["writer"],
  // app/rfps/[rfp_id]/requirements/actions.ts
  "app/rfps/[rfp_id]/requirements/actions.ts addArtifactAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts addRequirementAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts proposeFactAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts attachArtifactFile": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts attachKeyPersonnelAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts changeKindsAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts clearArtifactAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts editRequirementAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts joinWithNextAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts confirmListAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts confirmWordsAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts markArtifactProvidedAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts readLibraryCoverage": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts recordGateDisposition": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts recordSuggestedPasses": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts removeArtifactAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts removeRequirementAction": ["writer"],
  "app/rfps/[rfp_id]/requirements/actions.ts rereadAction": ["writer"],
  // app/rfps/[rfp_id]/review/actions.ts
  "app/rfps/[rfp_id]/review/actions.ts approveAnswer": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts approveQuestionDispatch": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts changeQuestionDue": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts changeQuestionExpert": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts draftQuestion": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts recordQuestionAnswer": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts restoreAnswer": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts saveEdit": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts sendAnswerBack": ["writer"],
  "app/rfps/[rfp_id]/review/actions.ts writeAnswer": ["writer"],
  // app/rfps/[rfp_id]/submission/actions.ts
  "app/rfps/[rfp_id]/submission/actions.ts confirmInstructionAction": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts readResponseAgain": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitAuthorization": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitMismatchResolution": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitNoArtifacts": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitOutcome": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitReceipt": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitSignOffFinalQa": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts submitStartFinalQa": ["writer"],
  "app/rfps/[rfp_id]/submission/actions.ts suggestPlacementsAction": ["writer"],
  // app/rfps/[rfp_id]/submission/debrief/actions.ts
  "app/rfps/[rfp_id]/submission/debrief/actions.ts editDebriefAction": ["writer"],
  "app/rfps/[rfp_id]/submission/debrief/actions.ts readNotesAction": ["writer"],
  "app/rfps/[rfp_id]/submission/debrief/actions.ts submitAnswerMark": ["writer"],
  "app/rfps/[rfp_id]/submission/debrief/actions.ts submitDebrief": ["writer"],
  // app/settings/actions.ts
  "app/settings/actions.ts loadDemoPackages": ["writer"],
  "app/settings/actions.ts saveTiers": ["operator"],
  // app/settings/agents/actions.ts
  "app/settings/agents/actions.ts createKeyAction": ["operator", "writer"],
  "app/settings/agents/actions.ts decideRequestAction": ["acting"],
  "app/settings/agents/actions.ts removeHookAction": ["operator"],
  "app/settings/agents/actions.ts revokeKeyAction": ["superAdmin", "writer"],
  "app/settings/agents/actions.ts setHookAction": ["operator"],
  "app/settings/agents/actions.ts setRoutineAction": ["superAdmin"],
  "app/settings/agents/actions.ts testHookAction": ["operator"],
  "app/settings/agents/actions.ts updateKeyAction": ["operator"],
  // app/settings/crm/actions.ts
  "app/settings/crm/actions.ts checkCrmConnection": ["writer"],
  "app/settings/crm/actions.ts previewCrmImport": ["writer"],
  "app/settings/crm/actions.ts previewCrmSync": ["writer"],
  "app/settings/crm/actions.ts previewCrmWrite": ["writer"],
  "app/settings/crm/actions.ts runCrmImport": ["acting"],
  "app/settings/crm/actions.ts runCrmSync": ["writer"],
  "app/settings/crm/actions.ts runCrmWrite": ["operator"],
  "app/settings/crm/actions.ts setCrmWriteAction": ["operator"],
  // app/settings/password-actions.ts: a person's own password, any role.
  "app/settings/password-actions.ts changePasswordAction": ["reader"],
  // app/settings/people/account-actions.ts
  "app/settings/people/account-actions.ts inviteAction": ["operator", "superAdmin"],
  "app/settings/people/account-actions.ts setRoleAction": ["operator", "superAdmin"],
  "app/settings/people/account-actions.ts signOutEverywhereAction": ["superAdmin"],
  "app/settings/people/account-actions.ts turnOffAction": ["operator", "superAdmin"],
  "app/settings/people/account-actions.ts erasePersonAction": ["operator", "superAdmin"],
  "app/settings/people/account-actions.ts unlockAccountAction": ["superAdmin"],
  // app/settings/people/actions.ts
  "app/settings/people/actions.ts addPersonFile": ["superAdmin"],
  "app/settings/people/actions.ts addPersonFromPicker": ["superAdmin"],
  "app/settings/people/actions.ts createSubjectArea": ["superAdmin"],
  "app/settings/people/actions.ts removeArea": ["superAdmin"],
  "app/settings/people/actions.ts renameArea": ["superAdmin"],
  "app/settings/people/actions.ts savePerson": ["operator", "superAdmin"],
  "app/settings/people/actions.ts setAreaCover": ["superAdmin"],
  "app/settings/people/actions.ts setPersonLeft": ["operator", "superAdmin"],
  // app/settings/system/backup-actions.ts
  "app/settings/system/backup-actions.ts backupNowAction": ["operator"],
  "app/settings/system/backup-actions.ts checkBackupAction": ["operator"],
  // app/settings/system/cases/actions.ts
  "app/settings/system/cases/actions.ts labelCaseAction": ["writer"],
  "app/settings/system/cases/actions.ts undoCaseAction": ["writer"],
  // app/settings/system/email-actions.ts
  "app/settings/system/email-actions.ts sendTestEmailAction": ["superAdmin"],
  "app/settings/system/email-actions.ts setEmailOnAction": ["superAdmin"],
  "app/settings/system/email-actions.ts setEmailOwnerAction": ["superAdmin"],
  // app/settings/system/labels/actions.ts
  "app/settings/system/labels/actions.ts labelPairAction": ["writer"],
  "app/settings/system/labels/actions.ts measureAction": ["writer"],
  "app/settings/system/labels/actions.ts samplePairsAction": ["writer"],
  "app/settings/system/labels/actions.ts undoLabelAction": ["writer"],
  // app/settings/system/portals/actions.ts
  "app/settings/system/portals/actions.ts previewPortalWatch": ["writer"],
  "app/settings/system/portals/actions.ts runPortalWatch": ["writer"],
  // app/settings/zone-actions.ts
  "app/settings/zone-actions.ts saveMyZoneAction": [],
  "app/settings/zone-actions.ts saveTeamZoneAction": ["superAdmin"],
  // app/sign-in/actions.ts
  "app/sign-in/actions.ts acceptInviteAction": [],
  "app/sign-in/actions.ts firstAdminAction": [],
  "app/sign-in/actions.ts signInAction": [],
  "app/sign-in/actions.ts signOutAction": [],
  // app/today/directory-actions.ts
  "app/today/directory-actions.ts moveLeaverWork": ["writer"],
  "app/today/directory-actions.ts nameDirectoryPerson": ["writer"],
  "app/today/directory-actions.ts setPersonAway": ["writer"],
  // app/today/recheck-actions.ts
  "app/today/recheck-actions.ts makeRecheckPacket": ["writer"],
  // app/work/actions.ts
  "app/work/actions.ts assignOwner": ["writer"],
  "app/work/actions.ts closeRfpAction": ["superAdmin"],
  "app/work/actions.ts createRfp": ["writer"],
  "app/work/actions.ts decideCrmMatchAction": ["writer"],
  "app/work/actions.ts reopenRfpAction": ["superAdmin"],
  "app/work/actions.ts saveRfpDetails": ["superAdmin"],
  "app/work/actions.ts settlePastDeadlineAction": ["superAdmin"],
  // app/work/delete-actions.ts
  "app/work/delete-actions.ts deleteContentAction": ["superAdmin"],
  "app/work/delete-actions.ts deleteRfpAction": ["superAdmin"],
  // lib/shell/palette-action.ts
  "lib/shell/palette-action.ts searchPaletteAction": ["reader"],
};

/** The actions that are deliberately open, with the reason. */
export const OPEN: Record<string, string> = {
  "app/admin-actions.ts unlockAdmin": "checks the admin password itself",
  "app/sign-in/actions.ts signInAction": "signing in",
  "app/sign-in/actions.ts firstAdminAction": "first super admin; refuses once one exists",
  "app/sign-in/actions.ts acceptInviteAction": "authenticated by the invite token",
  "app/sign-in/actions.ts signOutAction": "signing out",
  "app/r/[token]/actions.ts recordReviewAction": "authenticated by the review link's token (D-046)",
  "app/r/[token]/actions.ts recordExpertAnswerAction": "authenticated by the review link's token (D-046)",
  "app/r/[token]/actions.ts recordRouteAnswerAction": "authenticated by the review link's token (D-046, D-176)",
  "app/settings/zone-actions.ts saveMyZoneAction": "a person's own time zone, for them alone (D-164)",
};

/** Files whose every action is open, with the reason. D-131: getting started records only where each person is in it (who() checks site access). */
export const OPEN_FILES: Record<string, string> = { "app/onboarding-actions.ts": "per-person onboarding state (D-131)" };
