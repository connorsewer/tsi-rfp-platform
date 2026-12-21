/**
 * D-181: parity is a build rule. Every exported server action serves a definition, so Ask, the
 * page and an outside agent run the same act, or it is left out here with the reason; `parity.test.ts`
 * holds the tree to both. A new action is defined or excluded; there is no "not yet" baseline.
 */

/** The platform's own controls are the operator's, by hand, never Ask's or an agent's. */
const OPERATOR = "the platform operator's control, which no Ask turn or agent key may run (G-08)";

const ADMIN = "an account, key or setting a super admin changes by hand on its own page, never an AI act (G-07a, G-11b)";
const DELETE = "deleting is a super admin typing its name, and nothing that cannot be taken back is an AI act (D-145, D-181)";
const TOUR = "the tour is a person's own walk through the app";
const OUTSIDE_REVIEWER = "the outside reviewer's page: its token is a credential, and Ask never reads the page";
const LABEL = "each label must be the person's own read (D-116), and Ask never reads the page";
const READ = "a read the page draws as the person types or opens it; Ask reads the same through its views and app_search, and changes nothing";
const PREVIEW = "the preview the page shows before its own button; an act's card carries its own preview, and this changes nothing";
/** D-218: the page's own file picker. Ask takes a file the person attached through its own act, named here. */
const FILE = (act: string) => `the page's own file picker; Ask takes a file the person attached in Ask through ${act}, on a card (D-218)`;

/**
 * Never an act of Ask's: session mechanics a person does with their own hands, the operator's controls, and the
 * admin settings, deletes, tour, outside reviewer's page, labelling, reads, previews and file pickers. Keyed as the scan keys them.
 */
export const ASK_EXCLUDED: Record<string, string> = {
  "app/content/[id]/actions.ts findEntries": READ,
  "app/content/actions.ts addDocument": FILE("library_add_document"),
  "app/content/actions.ts addProposal": FILE("library_add_proposal"),
  "app/content/actions.ts proposalAddedBefore": PREVIEW,
  "app/content/actions.ts suggestedEntriesFor": READ,
  "app/content/actions.ts uploadLibraryCopy": FILE("library_upload_copy"),
  "app/content/bulk-actions.ts replacePreview": PREVIEW,
  "app/content/search/actions.ts composeLibraryAnswer": "composes an answer from the entries the person picked on the page; Ask answers from the library itself with library_search",
  "app/feedback/actions.ts answerFeedbackAction": "an answer on a feedback note is the sender's own words or the team's, cannot be taken back, and says where the note stands; Ask never answers or settles one on anyone's behalf (D-239)",
  "app/intake/actions.ts addRoutePerson": "adds the someone new an intake item's routing names, the step before the routing it serves; Ask adds a person with person_add, on a card",
  "app/intake/actions.ts importEmailFiles": FILE("intake_import_emails"),
  "app/onboarding-actions.ts answerHowAction": TOUR,
  "app/onboarding-actions.ts forgetTourAction": TOUR,
  "app/onboarding-actions.ts hideChecklistAction": TOUR,
  "app/onboarding-actions.ts practiceProgressAction": TOUR,
  "app/onboarding-actions.ts resetOnboardingAction": TOUR,
  "app/onboarding-actions.ts startPracticeAction": TOUR,
  "app/onboarding-actions.ts tourEndedAction": TOUR,
  "app/onboarding-actions.ts tourSeenAction": TOUR,
  "app/onboarding-actions.ts welcomeShownAction": TOUR,
  "app/onboarding-actions.ts welcomedAction": TOUR,
  "app/policy/actions.ts approvePolicyAction": "approving the policy is a super admin's word, and AI never approves",
  "app/content/facts/actions.ts undoFactDeleteAction": "the toast's Undo for Delete fact on the page; Ask undoes the same delete through Undo this turn (D-580)",
  "app/content/facts/actions.ts setCompanyValueAction": "D-547 v1 is a page act: Ask gets fact_company_value with the next replay re-record, so the manual changes once; its reverse is registered already",
  "app/content/facts/actions.ts undoCompanyValueAction": "the toast's Undo for setCompanyValueAction, a page act for now (D-547)",
  "app/content/facts/actions.ts undoFactValueAction": "the toast's Undo for Change value on the page; Ask undoes the same change through Undo this turn (D-574)",
  "app/content/facts/actions.ts setCertificationAction": "D-553: Ask already changes a certification through fact_change_value, which reads the status from the words; this is the page's form for the same change",
  "app/content/facts/actions.ts addFactAction": "adding a fact to the registry is a super admin's word on TSI's record, never an AI act (D-303)",
  "app/policy/actions.ts changePolicyAction": ADMIN,
  "app/policy/actions.ts resetPolicyAction": ADMIN,
  "app/policy/actions.ts retentionPreviewAction": PREVIEW,
  "app/r/[token]/actions.ts recordExpertAnswerAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts recordReviewAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts recordRouteAnswerAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts replyOnLinkAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts saveDocumentAnswerAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts finishDocumentAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts sendFileAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts sendGateFilesAction": OUTSIDE_REVIEWER,
  "app/r/[token]/actions.ts removeDocumentFileAction": OUTSIDE_REVIEWER,
  "app/rfps/[rfp_id]/crm-actions.ts crmAccountContactsAction": READ,
  "app/rfps/[rfp_id]/crm-actions.ts previewCrmCreateAction": PREVIEW,
  "app/rfps/[rfp_id]/requirements/actions.ts movePreviewAction": PREVIEW,
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts checkAsksAction": "no Ask way by design: a charged read whose answer is the panel beside the letter and summary boxes, where the person reads it and decides; Ask has no view of the saved words to show it on, and a person presses it there (D-269)",
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts confirmLetterWordsAction": "keeping Signet's letter as a person's own words is that person's word on what goes to the buyer, and AI never confirms (D-414)",
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts confirmSummaryWordsAction": "keeping Signet's draft of the proposal's summary as a person's own words is that person's word on what goes to the buyer, and AI never confirms (D-265)",
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts editAsksAction": "no Ask way by design: a person's own correction of Signet's split of the RFP's words, by hand beside them; AI never edits the list it is checked against (D-269)",
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts markAskAction": "no Ask way by design: saying an ask is done in Word, or that a person checked a commitment, is that person's word on what goes to the buyer, and AI never confirms (D-269)",
  "app/rfps/[rfp_id]/drafting/proposal/actions.ts undoAsksEditAction": "no Ask way by design: the Undo in the message after a person's own list edit, which Ask never makes (D-269)",
  "app/rfps/[rfp_id]/exhibits/actions.ts uploadExhibits": FILE("exhibit_add_from_ask_file"),
  "app/rfps/[rfp_id]/exhibits/actions.ts uploadPicture": FILE("exhibit_add_from_ask_file"),
  "app/rfps/[rfp_id]/exhibits/actions.ts uploadExhibitVersion": FILE("exhibit_new_version_from_ask_file"),
  "app/rfps/[rfp_id]/package/actions.ts addFiles": FILE("package_add_files"),
  "app/rfps/[rfp_id]/review/actions.ts removeExpertFileAction": "no Ask way by design: a file placed by mistake is taken out on the page, beside the list of files and Signet's reading of them, by the writer who sees it; an answer already recorded with it keeps it (D-337b2)",
  "app/rfps/[rfp_id]/requirements/gates-export/actions.ts gatesExportText": READ,
  "app/rfps/[rfp_id]/export/actions.ts uploadEditedCopy": FILE("rfp_upload_edited_copy"),
  "app/rfps/[rfp_id]/export/actions.ts bringBackFromExcel": FILE("rfp_upload_edited_copy"),
  "app/rfps/[rfp_id]/submission/actions.ts markReminderAction": "no Ask way by design: saying the client's logo is added or the letter is signed is that person's word on what they did outside Signet, and AI never marks it (D-417, as D-269)",
  "app/settings/actions.ts loadDemoPackages": "loads the demo's sample packages, a setup step done by hand",
  "app/settings/agents/actions.ts createKeyAction": OPERATOR,
  "app/settings/agents/actions.ts decideRequestAction": "an outside agent's request is decided by a person, never by another AI (R-10)",
  "app/settings/agents/actions.ts revokeKeyAction": ADMIN,
  "app/settings/agents/actions.ts setRoutineAction": ADMIN,
  "app/settings/crm/actions.ts checkCrmConnection": PREVIEW,
  "app/settings/crm/actions.ts previewCrmImport": PREVIEW,
  "app/settings/crm/actions.ts previewCrmSync": PREVIEW,
  "app/settings/crm/actions.ts previewCrmWrite": PREVIEW,
  "app/settings/crm/actions.ts runCrmImport": "imports the CRM's .xlsx export, a file the person picks on their computer; Ask has no file to hand over",
  "app/settings/people/account-actions.ts inviteAction": OPERATOR,
  "app/settings/people/account-actions.ts setRoleAction": OPERATOR,
  "app/settings/people/account-actions.ts signOutEverywhereAction": ADMIN,
  "app/settings/people/account-actions.ts turnOffAction": OPERATOR,
  "app/settings/people/actions.ts addPersonFile": FILE("person_add_file"),
  "app/settings/people/actions.ts copyExpertLinkAction": "no Ask way by design: an expert's link is a key that answers as them, and an Ask conversation is saved and can be shared, so a link is never shown in Ask (D-341)",
  "app/settings/people/actions.ts savePerson": OPERATOR,
  "app/settings/people/actions.ts setPersonLeft": OPERATOR,
  "app/settings/system/ask-flags/actions.ts labelFlagAction": "a super admin's own call on whether Ask's answer was a miss (D-116's rule: the label is the person's own read); Ask never reads the page",
  "app/settings/system/cases/actions.ts labelCaseAction": LABEL,
  "app/settings/system/cases/actions.ts undoCaseAction": LABEL,
  "app/settings/system/ai-reader-actions.ts setAiReaderAction": ADMIN,
  "app/settings/system/email-actions.ts sendTestEmailAction": ADMIN,
  "app/settings/system/email-actions.ts setEmailOnAction": ADMIN,
  "app/settings/system/email-actions.ts setEmailOwnerAction": ADMIN,
  "app/settings/system/labels/actions.ts labelPairAction": LABEL,
  "app/settings/system/labels/actions.ts measureAction": LABEL,
  "app/settings/system/labels/actions.ts samplePairsAction": LABEL,
  "app/settings/system/labels/actions.ts undoLabelAction": LABEL,
  "app/settings/system/portals/actions.ts previewPortalWatch": PREVIEW,
  "app/settings/rfp-view-actions.ts saveMyRfpViewAction": "a person's own choice of Lite or Full, set by them on Settings or the RFP bar",
  "app/settings/zone-actions.ts saveMyZoneAction": "a person's own time zone, set on their own settings page",
  "app/settings/zone-actions.ts saveTeamZoneAction": ADMIN,
  "app/work/delete-actions.ts deleteContentAction": DELETE,
  "app/work/delete-actions.ts deleteRfpAction": DELETE,
  "lib/shell/palette-action.ts searchPaletteAction": READ,
  "app/admin-actions.ts unlockAdmin": "the admin password is typed by a person into the page (D-075)",
  "app/sign-in/actions.ts signInAction": "signing in is the session itself",
  "app/sign-in/actions.ts signOutAction": "signing out is the session itself",
  "app/sign-in/actions.ts firstAdminAction": "making the first super admin happens once, before anyone can sign in",
  "app/sign-in/actions.ts acceptInviteAction": "accepting an invite is a person setting their own password",
  "app/settings/actions.ts saveTiers": OPERATOR,
  "app/settings/agents/actions.ts removeHookAction": OPERATOR,
  "app/settings/agents/actions.ts setHookAction": OPERATOR,
  "app/settings/agents/actions.ts testHookAction": OPERATOR,
  "app/settings/agents/actions.ts updateKeyAction": OPERATOR,
  "app/settings/crm/actions.ts runCrmWrite": OPERATOR,
  "app/settings/crm/actions.ts setCrmWriteAction": OPERATOR,
  "app/settings/crm/actions.ts setCrmOwnedWritesAction": OPERATOR,
  "app/settings/system/backup-actions.ts backupNowAction": OPERATOR,
  "app/settings/system/backup-actions.ts checkBackupAction": OPERATOR,
  "app/settings/password-actions.ts changePasswordAction": "a person's own password, never Ask's (G-07a)",
  "app/settings/people/account-actions.ts erasePersonAction": "erasing a person is a super admin typing their name, never an AI act (G-11b)",
  "app/settings/people/account-actions.ts unlockAccountAction": "lifting a sign-in lock is a super admin's call on who was guessing, never an AI act (G-07a)",
};

/**
 * What the guard finds wrong, in words that say what to do. `actions` is the scan
 * (`scanServerActions`): each exported action, keyed "file name", with the definition it serves.
 */
export function parityProblems(input: { actions: Record<string, string | null>; defined: ReadonlySet<string>; excluded: Record<string, string> }): string[] {
  const { actions, defined, excluded } = input;
  const problems: string[] = [];
  for (const [key, served] of Object.entries(actions)) {
    if (served && !defined.has(served)) problems.push(`${key} serves "${served}", which no definition in lib/actions/registry.ts has.`);
    if (served && excluded[key]) problems.push(`${key} is defined now: take it off ASK_EXCLUDED.`);
    if (!served && !excluded[key])
      problems.push(`${key} has no definition. Define it with defineAction in lib/ and export it with serverAction("name", …), or list it in ASK_EXCLUDED with the reason.`);
  }
  for (const [key, reason] of Object.entries(excluded)) {
    if (!(key in actions)) problems.push(`${key} is in ASK_EXCLUDED but no longer exists.`);
    if (!reason.trim()) problems.push(`${key} is in ASK_EXCLUDED without a reason.`);
  }
  return problems;
}
